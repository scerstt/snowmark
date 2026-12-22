/* One worker per source: owns the file, decodes it, scores it, and serves frames to the viewer. */
function WorkerMain() {
  const A = EngineFactory(ENGINE_WASM), D = DemuxFactory(), S = SimFactory();
  let src = null, crop = { x: 0, y: 0, w: 1, h: 1 }, stream = null, times = null, stop = false, job = Promise.resolve();
  const work = new OffscreenCanvas(640, 480), wctx = work.getContext('2d', { willReadFrequently: true });
  const post = (m, tr) => self.postMessage(m, tr || []);

  const dims = f => [f.displayWidth || f.width, f.displayHeight || f.height];
  function pixels(f, c = crop) {
    const [w, h] = dims(f); wctx.imageSmoothingQuality = 'medium';
    wctx.drawImage(f, c.x * w, c.y * h, c.w * w, c.h * h, 0, 0, 640, 480);
    return wctx.getImageData(0, 0, 640, 480).data;
  }

  // Yields decoded frames for samples a..b (decode order) in presentation order. Survives damaged stretches.
  async function* decode(a, b) {
    if (src.kind === 'demo') { for (let i = a; i < b; i++) { const c = new OffscreenCanvas(640, 480); c.getContext('2d').putImageData(new ImageData(S.demoFrame(src.demo, i, 640, 480), 640, 480), 0, 0); const f = c.transferToImageBitmap(); yield { f, pts: src.samples[i].pts }; } return; }
    if (src.kind === 'mjpeg') {
      let good = 0;
      for (let i = a; i < b; i++) {
        let f; try { f = await createImageBitmap(new Blob([await src.read(src.samples[i])], { type: 'image/jpeg' })); good++; } catch (e) { src.damaged++; continue; }
        yield { f, pts: src.samples[i].pts };
      }
      if (!good) throw new D.Unsupported('None of the JPEG frames in this file could be decoded.');
      return;
    }
    let i = a, got = 0, restarts = 0;
    while (i < b) {
      const q = []; let wake = null, err = null, done = false, flushing = false;
      const bump = () => { if (wake) { const w = wake; wake = null; w(); } };
      const dec = new VideoDecoder({ output: f => { q.push(f); bump(); }, error: e => { err = e; bump(); } });
      dec.ondequeue = bump;
      try {
        dec.configure(src.config);
        for (;;) {
          if (q.length) { const f = q.shift(); got++; yield { f, pts: f.timestamp }; continue; }
          if (err || done) break;
          if (i < b && dec.decodeQueueSize < 8) {
            const s = src.samples[i], data = await src.read(s); if (err) continue;
            dec.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: s.pts, data })); i++; continue;
          }
          if (i >= b && !flushing) { flushing = true; dec.flush().then(() => { done = true; bump(); }, e => { err = err || e; bump(); }); }
          await new Promise(r => { wake = r; });
        }
      } catch (e) { err = err || e; } finally { for (const f of q) f.close(); if (dec.state !== 'closed') dec.close(); }
      if (!err) return;
      if (!got && restarts >= 2) throw new D.Unsupported('The browser could not decode this video (' + src.codec + ').');
      if (++restarts > 200) return;
      src.damaged++; while (i < b && !src.samples[i].key) i++; // resume at the next clean entry point
    }
    if (!got) throw new D.Unsupported('The browser could not decode this video (' + src.codec + ').');
  }

  const grab = async (a, b, want) => { let hit = null; for await (const x of decode(a, b)) { if (want === undefined || x.pts === want) { if (hit) hit.f.close(); hit = x; if (want !== undefined) break; } else x.f.close(); } return hit; };

  function shot(f, maxW = 960, c = crop) {
    const [w, h] = dims(f), k = Math.min(1, maxW / (c.w * w)), o = new OffscreenCanvas(Math.max(1, Math.round(c.w * w * k)), Math.max(1, Math.round(c.h * h * k)));
    o.getContext('2d').drawImage(f, c.x * w, c.y * h, c.w * w, c.h * h, 0, 0, o.width, o.height); return o.transferToImageBitmap();
  }
  const luma = d => { const o = new Float32Array(160 * 120); for (let y = 0; y < 120; y++) for (let x = 0; x < 160; x++) { const p = (y * 4 * 640 + x * 4) * 4; o[y * 160 + x] = 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2]; } return o; };

  async function open(m) {
    if (m.demo !== undefined) { src = { kind: 'demo', demo: m.demo, codec: 'simulated', container: 'built-in', width: 640, height: 480, samples: Array.from({ length: S.FPS * S.SECONDS }, (_, i) => ({ pts: Math.round(i / S.FPS * 1e6), key: true })) }; }
    else {
      src = await D.open(m.file);
      if (src.kind === 'video') {
        if (typeof VideoDecoder === 'undefined') throw new D.Unsupported('This browser has no WebCodecs support. Use a current Chrome or Edge.');
        const ok = await VideoDecoder.isConfigSupported(src.config).catch(() => ({ supported: false }));
        if (!ok.supported) throw new D.Unsupported(/^h(vc|ev)1/.test(src.codec) ? 'This is HEVC (H.265) video and this browser/GPU can\'t decode it. Try Chrome or Edge with hardware acceleration on, or convert it to H.264.' : 'This browser can\'t decode ' + src.codec + ' video.');
      }
    }
    src.damaged = 0; src.samples = Array.from(src.samples);
    const n = src.samples.length, keys = []; src.samples.forEach((s, i) => { if (s.key) keys.push(i); });
    if (!keys.length) throw new D.Unsupported('The video has no keyframe to start decoding from.');
    src.first = keys[0]; const lumas = [], full = { x: 0, y: 0, w: 1, h: 1 }; let thumb = null, mid = null;
    for (let k = 0; k < Math.min(12, keys.length); k++) {
      const i = keys[Math.floor(k * keys.length / Math.min(12, keys.length))];
      let x; try { x = await grab(i, i + 1); } catch (e) { continue; } if (!x) continue;
      [src.width, src.height] = dims(x.f); lumas.push(luma(pixels(x.f, full)));
      if (!mid || k <= 6) { if (mid) mid.close(); mid = shot(x.f, 320, full); } x.f.close();
    }
    if (!lumas.length) throw new D.Unsupported('The browser could not decode this video (' + src.codec + ').');
    src.auto = lumas.length > 2 ? A.activeArea(lumas) : full; crop = src.auto;
    const pts = src.samples.map(s => s.pts).sort((a, b) => a - b), dur = pts[n - 1] / 1e6;
    post({ type: 'opened', info: { width: src.width, height: src.height, frames: n, duration: dur + (n > 1 ? dur / (n - 1) : 0), fps: n > 1 ? (n - 1) / dur : 0, codec: src.codec, container: src.container, crop }, thumb: mid }, [mid]);
  }

  function finish(opts) { const r = stream.finish(opts.freezeIsLoss !== false, opts.gain || 1); post({ type: 'done', r, damaged: src ? Math.max(0, src.samples.length - stream.count) : 0 }); }
  function begin() { if (stream) stream.free(); stream = A.createSession(); times = []; }

  async function analyze(m) {
    stop = false; if (m.crop) crop = m.crop; begin(); let n = 0, last = 0;
    for await (const { f, pts } of decode(src.first, src.samples.length)) {
      try { stream.push(pixels(f), pts / 1e6); times.push(pts); } finally { f.close(); }
      n++; const now = performance.now();
      if (now - last > 200) { last = now; post({ type: 'progress', n, total: src.samples.length - src.first }); await new Promise(r => setTimeout(r)); if (stop) return post({ type: 'stopped' }); }
    }
    if (n < 2) throw new D.Unsupported('Fewer than two frames could be decoded.');
    finish(m.opts);
  }

  async function frame(m) {
    const map = stream ? stream.map(m.i) : null;
    const pts = times[m.i], S0 = src.samples; let at = S0.findIndex(s => s.pts === pts);
    let a = at; while (a > 0 && !S0[a].key) a--;
    let e = at + 1; if (src.kind === 'video') e = Math.min(S0.length, at + 1);
    let x = await grab(a, e, S0[at].pts);
    if (!x) return post({ type: 'frame', req: m.req, bitmap: null, map });
    const b = shot(x.f); x.f.close(); post({ type: 'frame', req: m.req, bitmap: b, map }, [b]);
  }

  const handlers = { open, analyze, frame, finalize: m => finish(m.opts) };
  self.onmessage = e => {
    const m = e.data; if (m.type === 'stop') { stop = true; return; }
    job = job.then(() => handlers[m.type](m)).catch(err => post({ type: 'error', req: m.req, during: m.type, message: err instanceof D.Unsupported ? err.message : 'Unexpected problem reading this video: ' + err.message }));
  };
}
