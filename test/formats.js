/* Browser test: with test/serve.js running, open the app and run in the console:
 *   await import('/test/formats.js').then(m => m.run())
 * Builds real files in each container from the same simulated clip and compares their scores with the raw frames. */
const S = SimFactory(), W = 640, H = 480, N = 90, FROM = 230;
const cat = parts => new Uint8Array(parts.flatMap(p => p instanceof Uint8Array ? [...p] : p));
const le = (v, n = 4) => Array.from({ length: n }, (_, i) => (v >>> (8 * i)) & 255), be = (v, n = 4) => le(v, n).reverse(), str = s => [...s].map(c => c.charCodeAt(0));
const canvas = (w, h) => { const c = new OffscreenCanvas(w, h); return [c, c.getContext('2d')]; };

async function encode(frames, codec, extra = {}, gop = 30) {
  const out = [], enc = new VideoEncoder({ output: (c, m) => { if (m?.decoderConfig?.description) out.priv = new Uint8Array(m.decoderConfig.description.slice(0)); const d = new Uint8Array(c.byteLength); c.copyTo(d); out.push({ d, pts: c.timestamp, key: c.type === 'key' }); }, error: e => { throw e; } });
  enc.configure({ codec, width: W, height: H, bitrate: 12e6, framerate: 30, ...extra });
  frames.forEach((c, i) => { const f = new VideoFrame(c, { timestamp: Math.round(i * 1e6 / 30) }); enc.encode(f, { keyFrame: i % gop === 0 }); f.close(); });
  await enc.flush(); return out;
}
function avi(chunks, fourcc, w, h, unfinished) {
  const box = (id, d) => [Uint8Array.from([...str(id), ...le(d.reduce((a, p) => a + p.length, 0))]), ...d];
  const strh = [...str('vids'), ...str(fourcc), ...le(0), ...le(0), ...le(0), ...le(1), ...le(30), ...le(0), ...le(chunks.length), ...le(0), ...le(0), ...le(0), ...le(0, 8)];
  const strf = [...le(40), ...le(w), ...le(h), ...le(1, 2), ...le(24, 2), ...str(fourcc), ...le(w * h * 3), ...le(0, 16)];
  const hdrl = box('LIST', [str('hdrl'), ...box('avih', [le(33333), Array(52).fill(0)]), ...box('LIST', [str('strl'), ...box('strh', [strh]), ...box('strf', [strf])])]);
  const body = chunks.flatMap(d => [Uint8Array.from([...str('00dc'), ...le(d.length)]), d, new Uint8Array(d.length & 1)]);
  const movi = box('LIST', [str('movi'), ...body]), riff = box('RIFF', [str('AVI '), ...hdrl, ...movi]);
  if (unfinished) { movi[0].set(le(0), 4); riff[0].set(le(0), 4); } // header never updated, as after a power cut
  return riff;
}
// Like some real DVRs: every chunk starts on a 512-byte boundary with junk in between, and held frames are only in the index.
function paddedAvi(chunks, w, h, withIndex) {
  const plain = cat(avi([], 'MJPG', w, h)), at = plain.length - 12, parts = [plain.slice(0, at)], idx = []; let pos = at;
  const put = u => { parts.push(u); pos += u.length; }, junk = n => Uint8Array.from({ length: n }, (_, i) => 33 + (i * 37 + pos) % 90);
  put(Uint8Array.from([...str('JUNK'), ...le(1024 - at - 20)])); put(new Uint8Array(1024 - at - 20)); const list = Uint8Array.from([...str('LIST'), 0, 0, 0, 0, ...str('movi')]), movi = pos + 8; put(list);
  chunks.forEach((d, i) => { if (withIndex && i % 10 === 5) { idx.push(idx[idx.length - 1]); return; } idx.push([pos - movi, d.length]); put(Uint8Array.from([...str('00dc'), ...le(d.length)])); put(d); put(junk(-pos & 511)); });
  list.set(le(pos - movi), 4); if (withIndex) put(Uint8Array.from([...str('idx1'), ...le(idx.length * 16), ...idx.flatMap(([o, n]) => [...str('00dc'), ...le(16), ...le(o), ...le(n)])]));
  parts[0].set(le(pos - 8), 4); return parts;
}
function mkv(chunks, codec, groups) {
  const id = n => be(n, n > 0xffffff ? 4 : n > 0xffff ? 3 : n > 0xff ? 2 : 1), len = n => [0x10 | n >>> 24, ...be(n, 3)];
  const box = (n, ...d) => { const body = cat(d); return cat([[...id(n), ...len(body.length)], body]); };
  const track = [box(0xd7, [1]), box(0x83, [1]), box(0x86, str(codec)), box(0xe0, box(0xb0, be(W, 2)), box(0xba, be(H, 2)))]; if (chunks.priv) track.push(box(0x63a2, chunks.priv));
  const clusters = []; for (let i = 0; i < chunks.length; i += 30) clusters.push(box(0x1f43b675, box(0xe7, be(i * 33, 3)), ...chunks.slice(i, i + 30).map((c, k) => {
    const head = [0x81, ...be(k * 33, 2)]; return groups ? box(0xa0, box(0xa1, [...head, 0], c.d), ...(c.key ? [] : [box(0xfb, [0xdf])])) : box(0xa3, [...head, c.key ? 0x80 : 0], c.d); })));
  return [box(0x1a45dfa3, box(0x4282, str('matroska'))), cat([[...id(0x18538067), 1, 255, 255, 255, 255, 255, 255, 255]]), box(0x1549a966, box(0x2ad7b1, be(1e6, 3))), box(0x1654ae6b, box(0xae, ...track)), ...clusters];
}
function ts(chunks) {
  const pk = [], cc = {};
  const packet = (pid, pusi, data) => { const p = new Uint8Array(188).fill(255); cc[pid] = ((cc[pid] ?? -1) + 1) & 15; const stuff = 184 - data.length; p.set([0x47, (pusi ? 64 : 0) | pid >> 8, pid & 255, (stuff ? 0x30 : 0x10) | cc[pid]]); if (stuff) { p[4] = stuff - 1; if (stuff > 1) p[5] = 0; } p.set(data, 188 - data.length); pk.push(p); };
  const table = (pid, b) => { const p = new Uint8Array(184).fill(255); p.set([0, ...b, 0, 0, 0, 0]); packet(pid, true, p); };
  chunks.forEach((c, i) => {
    if (i % 30 === 0) { table(0, [0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0]); table(256, [2, 0xb0, 18, 0, 1, 0xc1, 0, 0, 0xe1, 1, 0xf0, 0, 0x1b, 0xe1, 1, 0xf0, 0]); }
    const t = Math.round(c.pts * 0.09) + 126000, pts = [0x21 | (Math.floor(t / 2 ** 30) & 7) << 1, (t >> 22) & 255, 1 | ((t >> 14) & 254), (t >> 7) & 255, 1 | ((t << 1) & 254)];
    const pes = new Uint8Array(14 + c.d.length); pes.set([0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5, ...pts]); pes.set(c.d, 14);
    for (let o = 0; o < pes.length; o += 184) packet(257, o === 0, pes.subarray(o, o + 184));
  });
  return pk;
}
async function record(frames, type) {
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), st = c.captureStream(0), tr = st.getVideoTracks()[0], parts = [];
  const r = new MediaRecorder(st, { mimeType: type, videoBitsPerSecond: 12e6 }); r.ondataavailable = e => parts.push(e.data); r.start(500);
  for (const f of frames) { g.drawImage(f, 0, 0); tr.requestFrame(); await new Promise(r => setTimeout(r, 33)); }
  await new Promise(x => { r.onstop = x; r.stop(); }); return parts;
}

export async function run() {
  const frames = Array.from({ length: N }, (_, i) => { const [c, g] = canvas(W, H); g.putImageData(new ImageData(S.demoFrame(1, FROM + i, W, H), W, H), 0, 0); return c; });
  const st = EngineFactory(ENGINE_WASM).createSession(); frames.forEach((c, i) => st.push(c.getContext('2d').getImageData(0, 0, W, H).data, i / 30));
  const raw = st.finish(true), mean = a => a.reduce((x, y) => x + y, 0) / a.length, truth = mean([...raw.score]);
  const jpg = async (c, q = 0.92) => new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: q })).arrayBuffer());
  const wide = frames.map(f => { const [c, g] = canvas(1280, 720); g.fillStyle = '#000'; g.fillRect(0, 0, 1280, 720); g.drawImage(f, 160, 0, 960, 720); return c; });
  // The browser records these in real time, so nothing else may compete with it: dropped frames would show up as freezes.
  const webm = await record(frames, 'video/webm;codecs=vp8'), mp4 = MediaRecorder.isTypeSupported('video/mp4;codecs=avc1.42001f') ? await record(frames, 'video/mp4;codecs=avc1.42001f') : null;
  const [enc, avc, vp9, jpgs, jpgsWide] = await Promise.all([encode(frames, 'avc1.42001f', { avc: { format: 'annexb' } }), encode(frames, 'avc1.42001f'), encode(frames, 'vp09.00.31.08'), Promise.all(frames.map(c => jpg(c))), Promise.all(wide.map(c => jpg(c)))]);
  const bad = enc.map(c => c.d.slice()); for (let i = 40; i < 50; i++) bad[i].fill(0xA5, 5);
  const files = {
    'mjpeg.avi': avi(jpgs, 'MJPG', W, H), 'mjpeg-unfinished.avi': avi(jpgs, 'MJPG', W, H, true), 'padded-index.avi': paddedAvi(jpgs, W, H, true), 'padded.avi': paddedAvi(jpgs, W, H, false), 'pillarbox.avi': avi(jpgsWide, 'MJPG', 1280, 720), 'h264.avi': avi(enc.map(c => c.d), 'H264', W, H),
    'damaged.avi': avi(bad, 'H264', W, H), 'h264.ts': ts(enc), 'h264.mkv': mkv(avc, 'V_MPEG4/ISO/AVC', true), 'vp9.webm': mkv(vp9, 'V_VP9', false), 'recorded.webm': webm, 'junk.mp4': [new Uint8Array(5000).fill(65)], 'xvid.avi': avi([new Uint8Array(100)], 'XVID', W, H),
  };
  if (mp4) files['fragmented.mp4'] = mp4;
  const sys = await fetch('/test/tmp-system.mp4'); if (sys.ok) files['system.mp4'] = [await sys.blob()];
  const list = Object.entries(files).map(([n, p]) => new Source(n, new File(p.map(x => x instanceof Blob || x instanceof Uint8Array ? x : Uint8Array.from(x)), n)));
  while (list.some(s => s.state === 'opening')) await new Promise(r => setTimeout(r, 50));
  const rows = await Promise.all(list.map(async s => {
    if (s.state === 'error') return { file: s.name, error: s.meta.textContent };
    const t0 = performance.now(); await s.analyze({ freezeIsLoss: true }); const ms = performance.now() - t0;
    if (!s.r) return { file: s.name, error: s.meta.textContent };
    const fr = await s.frame(Math.floor(s.r.t.length / 2));
    return { file: s.name, frames: s.r.t.length + '/' + s.info.frames, fps: +s.info.fps.toFixed(1), codec: s.info.codec, score: +mean([...s.r.score]).toFixed(1), crop: Object.values(s.info.crop).map(v => v.toFixed(2)).join(' '), damaged: s.damaged, frozen: [...s.r.flags].filter(f => f & 2).length, copies: [...s.r.flags].filter(f => f & 8).length, unfrozen: +mean([...s.r.score].filter((_, i) => !(s.r.flags[i] & 2))).toFixed(1), view: fr.bitmap ? fr.bitmap.width + 'x' + fr.bitmap.height : 'none', msPerFrame: +(ms / s.r.t.length).toFixed(1) };
  }));
  const solo = new Source('solo', new File([cat(files['h264.avi'])], 'solo.avi')); while (solo.state === 'opening') await new Promise(r => setTimeout(r, 20));
  const t1 = performance.now(); await solo.analyze({}); const soloMs = +((performance.now() - t1) / 90).toFixed(1); solo.close();
  list.forEach(s => s.close()); return { truth: +truth.toFixed(1), rows, soloMs };
}
