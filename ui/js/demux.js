/* Minimal container parsers (MP4/MOV, AVI, MPEG-TS, MKV/WebM) giving exact access to every video frame.
 * Result: { kind: 'video'|'mjpeg', config, width, height, samples: [{off, size, pts, key}], read(sample) }
 * samples are in decode order, pts in microseconds. */
function DemuxFactory() {
  class Unsupported extends Error {}
  const hex = (n, w = 2) => n.toString(16).toUpperCase().padStart(w, '0');

  function reader(file) {
    let start = 0, buf = new Uint8Array(0); const WIN = 8 << 20;
    return {
      size: file.size,
      async get(off, len) {
        len = Math.max(0, Math.min(len, file.size - off));
        if (off < start || off + len > start + buf.length) {
          start = off; buf = new Uint8Array(await file.slice(off, off + Math.max(len, WIN)).arrayBuffer());
        }
        return buf.subarray(off - start, off - start + len);
      },
    };
  }
  const view = u => new DataView(u.buffer, u.byteOffset, u.byteLength);
  const cc = (u, o) => String.fromCharCode(u[o], u[o + 1], u[o + 2], u[o + 3]);

  async function open(file) {
    const r = reader(file), h = await r.get(0, 400);
    if (h.length < 16) throw new Unsupported('The file is empty.');
    let d;
    if (cc(h, 0) === 'RIFF' && cc(h, 8) === 'AVI ') d = await avi(r);
    else if ((h[0] === 0x47 && h[188] === 0x47) || (h[4] === 0x47 && h[196] === 0x47)) d = await ts(r, h[0] === 0x47 && h[188] === 0x47 ? 188 : 192);
    else if (['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip', 'styp'].includes(cc(h, 4))) d = await mp4(r);
    else if (view(h).getUint32(0) === 0x1a45dfa3) d = await mkv(r);
    else throw new Unsupported('This isn\'t a format Snowmark can read. Convert it to MP4 (H.264) and add it again.');
    if (!d.samples.length) throw new Unsupported('No video frames found in this file.');
    d.read = d.read || (async s => (await r.get(s.off, s.size)).slice());
    let min = Infinity; for (const s of d.samples) min = Math.min(min, s.pts);
    for (const s of d.samples) s.pts -= min;
    return d;
  }

  // ---- MP4 / MOV ----------------------------------------------------------
  function* boxes(u, from = 0, to = u.length) {
    const v = view(u);
    while (from + 8 <= to) {
      let size = v.getUint32(from), head = 8; const type = cc(u, from + 4);
      if (size === 1) { size = Number(v.getBigUint64(from + 8)); head = 16; }
      if (size === 0) size = to - from;
      if (size < head) return;
      yield { type, start: from + head, end: Math.min(to, from + size) }; from += size;
    }
  }
  const find = (u, path, from, to) => {
    let b = { start: from || 0, end: to === undefined ? u.length : to };
    for (const p of path) { let f = null; for (const c of boxes(u, b.start, b.end)) if (c.type === p) { f = c; break; } if (!f) return null; b = f; }
    return b;
  };

  async function mp4(r) {
    let moov = null; const moofs = [];
    for (let off = 0; off + 8 <= r.size;) {
      const h = await r.get(off, 16), v = view(h); let size = v.getUint32(0), head = 8; const type = cc(h, 4);
      if (size === 1 && h.length >= 16) { size = Number(v.getBigUint64(8)); head = 16; }
      if (size === 0) size = r.size - off;
      if (size < head) break;
      if (type === 'moov') moov = (await r.get(off, size)).slice(head);
      if (type === 'moof') moofs.push({ off, u: (await r.get(off, size)).slice() });
      off += size;
    }
    if (!moov) throw new Unsupported('The recording was never finalised (its index is missing), usually because the DVR lost power. Repair it first, for example with "untrunc".');
    let trak = null;
    for (const b of boxes(moov)) if (b.type === 'trak') { const h = find(moov, ['mdia', 'hdlr'], b.start, b.end); if (h && cc(moov, h.start + 8) === 'vide') { trak = b; break; } }
    if (!trak) throw new Unsupported('No video track in this file.');
    const at = p => find(moov, p, trak.start, trak.end), v = view(moov);
    const mdhd = at(['mdia', 'mdhd']).start, scale = v.getUint32(mdhd + (moov[mdhd] ? 20 : 12));
    const tkhd = at(['tkhd']).start, id = v.getUint32(tkhd + (moov[tkhd] ? 20 : 12));
    const T = n => { const b = at(['mdia', 'minf', 'stbl', n]); return b ? b.start : -1; };
    const e = T('stsd') + 8, fmt = cc(moov, e + 4), eEnd = e + v.getUint32(e);
    const width = v.getUint16(e + 32), height = v.getUint16(e + 34);
    const cfg = {}; for (const b of boxes(moov, e + 86, eEnd)) cfg[b.type] = moov.slice(b.start, b.end);
    let kind = 'video', config = null;
    if (/^avc[13]$/.test(fmt) && cfg.avcC) config = { codec: 'avc1.' + hex(cfg.avcC[1]) + hex(cfg.avcC[2]) + hex(cfg.avcC[3]), description: cfg.avcC };
    else if (/^h(vc|ev)1$/.test(fmt) && cfg.hvcC) config = { codec: hevcCodec(cfg.hvcC, 1, fmt), description: cfg.hvcC };
    else if (fmt === 'av01' && cfg.av1C) config = { codec: av1Codec(cfg.av1C) };
    else if (fmt === 'vp09' && cfg.vpcC) { const a = cfg.vpcC, p = n => String(n).padStart(2, '0'); config = { codec: `vp09.${p(a[4])}.${p(a[5])}.${p(a[6] >> 4)}` }; }
    else if (/^(jpeg|mjpa|mjpb|MJPG)$/.test(fmt)) kind = 'mjpeg';
    else throw new Unsupported(`Video codec "${fmt.trim()}" can't be decoded here.`);
    if (config) { config.codedWidth = width; config.codedHeight = height; }

    const samples = [], stsz = T('stsz'), n = stsz < 0 ? 0 : v.getUint32(stsz + 8), fixed = stsz < 0 ? 0 : v.getUint32(stsz + 4);
    if (n) {
      const stts = T('stts'), ctts = T('ctts'), stsc = T('stsc'), stss = T('stss'), big = T('co64') >= 0, co = big ? T('co64') : T('stco');
      const nCo = v.getUint32(co + 4), nSc = v.getUint32(stsc + 4);
      for (let c = 0, sc = 0, i = 0; c < nCo && i < n; c++) {
        while (sc + 1 < nSc && v.getUint32(stsc + 8 + (sc + 1) * 12) <= c + 1) sc++;
        let off = big ? Number(v.getBigUint64(co + 8 + c * 8)) : v.getUint32(co + 8 + c * 4);
        for (let k = v.getUint32(stsc + 12 + sc * 12); k-- && i < n; i++) { const size = fixed || v.getUint32(stsz + 12 + i * 4); samples.push({ off, size, pts: 0, key: stss < 0 }); off += size; }
      }
      let i = 0, t = 0;
      for (let k = 0, m = v.getUint32(stts + 4); k < m; k++) for (let c = v.getUint32(stts + 8 + k * 8), d = v.getUint32(stts + 12 + k * 8); c-- && i < samples.length; i++, t += d) samples[i].pts = t;
      if (ctts >= 0) { i = 0; for (let k = 0, m = v.getUint32(ctts + 4); k < m; k++) for (let c = v.getUint32(ctts + 8 + k * 8), d = v.getInt32(ctts + 12 + k * 8); c-- && i < samples.length; i++) samples[i].pts += d; }
      if (stss >= 0) for (let k = 0, m = v.getUint32(stss + 4); k < m; k++) { const s = samples[v.getUint32(stss + 8 + k * 4) - 1]; if (s) s.key = true; }
    }
    // fragmented files
    let trex = { dur: 0, size: 0, flags: 0 }; const mvex = find(moov, ['mvex']);
    if (mvex) for (const b of boxes(moov, mvex.start, mvex.end)) if (b.type === 'trex' && v.getUint32(b.start + 4) === id) trex = { dur: v.getUint32(b.start + 12), size: v.getUint32(b.start + 16), flags: v.getUint32(b.start + 20) };
    let clock = 0;
    for (const m of moofs) {
      const f = view(m.u), root = find(m.u, ['moof']); if (!root) continue;
      for (const tr of boxes(m.u, root.start, root.end)) {
        if (tr.type !== 'traf') continue;
        const hd = find(m.u, ['tfhd'], tr.start, tr.end).start, fl = f.getUint32(hd) & 0xffffff; if (f.getUint32(hd + 4) !== id) continue;
        let p = hd + 8, base = m.off, dur = trex.dur, size = trex.size, flags = trex.flags;
        if (fl & 1) { base = Number(f.getBigUint64(p)); p += 8; } if (fl & 2) p += 4;
        if (fl & 8) { dur = f.getUint32(p); p += 4; } if (fl & 16) { size = f.getUint32(p); p += 4; } if (fl & 32) flags = f.getUint32(p);
        const dt = find(m.u, ['tfdt'], tr.start, tr.end); if (dt) clock = m.u[dt.start] ? Number(f.getBigUint64(dt.start + 4)) : f.getUint32(dt.start + 4);
        let off = base;
        for (const b of boxes(m.u, tr.start, tr.end)) {
          if (b.type !== 'trun') continue;
          const rf = f.getUint32(b.start) & 0xffffff, cnt = f.getUint32(b.start + 4); let q = b.start + 8, first = null;
          if (rf & 1) { off = base + f.getInt32(q); q += 4; } if (rf & 4) { first = f.getUint32(q); q += 4; }
          for (let k = 0; k < cnt; k++) {
            let d = dur, s = size, g = k === 0 && first !== null ? first : flags, c = 0;
            if (rf & 0x100) { d = f.getUint32(q); q += 4; } if (rf & 0x200) { s = f.getUint32(q); q += 4; } if (rf & 0x400) { g = f.getUint32(q); q += 4; } if (rf & 0x800) { c = f.getInt32(q); q += 4; }
            if (off + s <= r.size) samples.push({ off, size: s, pts: clock + c, key: !(g & 0x10000) }); off += s; clock += d;
          }
        }
      }
    }
    for (const s of samples) s.pts = Math.round(s.pts / scale * 1e6);
    if (samples.length && kind === 'video') samples[0].key = true;
    return { kind, config, width, height, samples: samples.filter(s => s.size > 0), codec: config ? config.codec : 'MJPEG', container: 'MP4/MOV' };
  }

  const av1Codec = a => `av01.${a[1] >> 5}.${String(a[1] & 31).padStart(2, '0')}${a[2] >> 7 ? 'H' : 'M'}.${a[2] & 64 ? '10' : '08'}`;

  function hevcCodec(u, o, tag) { // o points at general_profile_space/tier/profile
    const space = ['', 'A', 'B', 'C'][u[o] >> 6], tier = u[o] & 32 ? 'H' : 'L', profile = u[o] & 31;
    let compat = view(u).getUint32(o + 1), rev = 0; for (let i = 0; i < 32; i++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
    const cons = [...u.subarray(o + 5, o + 11)]; while (cons.length && !cons[cons.length - 1]) cons.pop();
    return `${tag}.${space}${profile}.${(rev >>> 0).toString(16)}.${tier}${u[o + 11]}${cons.map(c => '.' + c.toString(16).toUpperCase()).join('')}`;
  }

  // ---- raw H.264 / H.265 helpers -------------------------------------------
  function nals(u) {
    const out = [];
    for (let i = 0; i + 3 < u.length; i++) if (!u[i] && !u[i + 1] && u[i + 2] === 1) { out.push(i + 3); i += 3; }
    return out;
  }
  const isKey = (u, hevc) => nals(u).some(o => { const t = hevc ? (u[o] >> 1) & 63 : u[o] & 31; return hevc ? t >= 16 && t <= 21 : t === 5; });
  function annexbCodec(u, hevc) {
    for (const o of nals(u)) {
      if (!hevc && (u[o] & 31) === 7) return 'avc1.' + hex(u[o + 1]) + hex(u[o + 2]) + hex(u[o + 3]);
      if (hevc && ((u[o] >> 1) & 63) === 33) { // undo emulation prevention before reading profile_tier_level
        const raw = []; for (let i = o + 2, z = 0; raw.length < 20 && i < u.length; i++) { if (z >= 2 && u[i] === 3) { z = 0; continue; } z = u[i] ? 0 : z + 1; raw.push(u[i]); }
        return hevcCodec(Uint8Array.from(raw), 1, 'hev1');
      }
    }
    return null;
  }

  // ---- AVI ------------------------------------------------------------------
  const MJPEG = /mjpg|jpeg|dmb1|ijpg/i;
  async function avi(r) {
    let stream = -1, rate = 30, fourcc = '', width = 0, height = 0; let samples = [], slots = 0, movi = -1, index = null;
    // Some DVRs pad every frame to a sector boundary without saying so, and damaged files can hold junk between chunks.
    async function resync(off, end) {
      while (off + 8 <= end) {
        const u = (await r.get(off, Math.min(1 << 16, end - off))).slice(); if (u.length < 8) break;
        for (let i = 0; i + 8 <= u.length; i++) {
          if (u[i] !== 0x30 || u[i + 1] < 0x30 || u[i + 1] > 0x39 || !/^\d\dd[cb]$/.test(cc(u, i)) || +cc(u, i).slice(0, 2) !== stream) continue;
          const at = off + i, size = view(u).getUint32(i + 4, true); if (!size || at + 8 + size > end) continue;
          // The junk can include old chunk headers, so check that a whole JPEG really follows.
          if (MJPEG.test(fourcc)) { const a = (await r.get(at + 8, 2)).slice(), z = (await r.get(at + 8 + size - 16, 16)).slice(); if (a[0] !== 0xff || a[1] !== 0xd8 || !z.some((x, k) => x === 0xff && z[k + 1] === 0xd9)) continue; }
          return at;
        }
        off += u.length - 7;
      }
      return end;
    }
    async function walk(off, end, inMovi) {
      while (off + 8 <= end) {
        const h = await r.get(off, 12); if (h.length < 8) return;
        const id = cc(h, 0), size = view(h).getUint32(4, true); let stop = off + 8 + size;
        if (id === 'RIFF' || id === 'LIST') {
          const type = h.length >= 12 ? cc(h, 8) : '';
          if (type === 'strl') await strl(off + 12, stop);
          // Size 0 means the DVR died before writing it: everything up to the end is footage.
          else if (['AVI ', 'AVIX', 'hdrl', 'movi', 'rec '].includes(type)) { if (size <= 4) stop = end; if (type === 'movi' && movi < 0) movi = off + 8; await walk(off + 12, Math.min(stop, end), type === 'movi' || type === 'rec '); }
        } else if (/^\d\d[a-z]{2}$/i.test(id)) {
          if (+id.slice(0, 2) === stream && /d[cb]/i.test(id.slice(2))) { if (size && stop <= r.size) samples.push({ off: off + 8, size, pts: Math.round(slots / rate * 1e6), key: false }); slots++; }
        } else if (id === 'idx1') { if (!index) index = { off: off + 8, size }; if (inMovi) return; // the footage list was never closed
        } else if (inMovi && !/^(JUNK|ix\d\d)$/.test(id)) { off = await resync(Math.max(0, off - 1), end); continue;
        } else if (!/^[\x20-\x7e]{4}$/.test(id)) return; // damaged tail
        off = stop + (size & 1);
      }
    }
    let count = 0;
    async function strl(off, end) {
      const n = count++; let video = false;
      while (off + 8 <= end) {
        const h = (await r.get(off, 60)).slice(), v = view(h), id = cc(h, 0);
        if (id === 'strh' && cc(h, 8) === 'vids' && stream < 0) { video = true; stream = n; fourcc = cc(h, 12); const s = v.getUint32(28, true), q = v.getUint32(32, true); if (s && q) rate = q / s; }
        if (id === 'strf' && video) { width = v.getInt32(12, true); height = Math.abs(v.getInt32(16, true)); const c = cc(h, 24); if (/\w{4}/.test(c)) fourcc = c; }
        const size = v.getUint32(4, true); off += 8 + size + (size & 1);
      }
    }
    // The file's own index. It also lists a held frame again for each moment it stayed on screen, which keeps the timing right.
    async function fromIndex() {
      const u = (await r.get(index.off, index.size)).slice(), v = view(u), rows = [];
      for (let i = 0; i + 16 <= u.length; i += 16) if (/^\d\dd[cb]$/i.test(cc(u, i)) && +cc(u, i).slice(0, 2) === stream) rows.push({ id: cc(u, i), off: v.getUint32(i + 8, true), size: v.getUint32(i + 12, true) });
      if (rows.length <= slots) return; // the walk found everything
      const real = rows.filter(x => x.size), check = Array.from({ length: Math.min(40, real.length) }, (_, i, a) => real[Math.floor(i * real.length / 40 * (real.length < 40 ? 40 / real.length : 1))]);
      for (const base of [movi, 0]) { // offsets count from the footage list, or from the start of the file
        let good = check.length > 0;
        for (const x of check) { const h = await r.get(base + x.off, 8); if (h.length < 8 || cc(h, 0) !== x.id || view(h).getUint32(4, true) !== x.size) { good = false; break; } }
        if (!good) continue;
        let last = -1; samples = []; slots = rows.length;
        rows.forEach((x, i) => { const off = base + x.off + 8; if (x.size && off !== last && off + x.size <= r.size) samples.push({ off, size: x.size, pts: Math.round(i / rate * 1e6), key: false }); if (x.size) last = off; });
        return;
      }
    }
    await walk(0, r.size);
    if (index && stream >= 0) await fromIndex();
    if (stream < 0) throw new Unsupported('No video stream in this AVI.');
    const base = { width, height, samples, container: 'AVI' };
    if (MJPEG.test(fourcc)) { for (const s of samples) s.key = true; return { ...base, kind: 'mjpeg', codec: 'MJPEG' }; }
    const hevc = /hevc|h265|hvc1|hev1/i.test(fourcc);
    if (!hevc && !/h264|x264|avc1/i.test(fourcc)) throw new Unsupported(`This AVI uses the "${fourcc}" codec, which can't be decoded here.`);
    return annexb(base, hevc, async s => (await r.get(s.off, s.size)).slice());
  }

  async function annexb(base, hevc, read) {
    let codec = null;
    for (const s of base.samples) { const u = await read(s, 4096); if (isKey(u, hevc)) s.key = true; if (!codec) codec = annexbCodec(u, hevc); }
    if (!codec) throw new Unsupported('The video stream has no decoder settings (SPS), so it can\'t be decoded.');
    return { ...base, kind: 'video', config: { codec }, codec, read };
  }

  // ---- MPEG-TS ----------------------------------------------------------------
  async function ts(r, P) {
    const lead = P - 188, samples = []; let pmt = -1, pid = -1, hevc = false, cur = null, wrap = 0, lastPts = null, badType = null;
    const payload = (u, p) => { const af = (u[p + 3] >> 4) & 3; let o = p + 4; if (af & 2) o += 1 + u[p + 4]; return af & 1 && o < p + 188 ? o : -1; };
    for (let off = 0; off + P <= r.size;) {
      const u = await r.get(off, P * 8192), n = Math.floor(u.length / P);
      for (let k = 0; k < n; k++) {
        const p = k * P + lead; if (u[p] !== 0x47) continue;
        const id = (u[p + 1] & 31) << 8 | u[p + 2], pusi = u[p + 1] & 64;
        if (id === pid) { if (cur) cur.end = off + (k + 1) * P; } else if (id !== 0 && id !== pmt) continue;
        if (!pusi) continue;
        let o = payload(u, p); if (o < 0) continue;
        if (id === 0 && pmt < 0) { o += 1 + u[o]; for (let q = o + 8; q + 4 <= o + 3 + ((u[o + 1] & 15) << 8 | u[o + 2]) - 4; q += 4) if (u[q] << 8 | u[q + 1]) { pmt = (u[q + 2] & 31) << 8 | u[q + 3]; break; } }
        else if (id === pmt && pid < 0) {
          o += 1 + u[o]; const end = o + 3 + ((u[o + 1] & 15) << 8 | u[o + 2]) - 4;
          for (let q = o + 12 + ((u[o + 10] & 15) << 8 | u[o + 11]); q + 5 <= end; q += 5 + ((u[q + 3] & 15) << 8 | u[q + 4])) {
            if (u[q] === 0x1b || u[q] === 0x24) { pid = (u[q + 1] & 31) << 8 | u[q + 2]; hevc = u[q] === 0x24; break; } else if (u[q] === 2 || u[q] === 0x10) badType = u[q];
          }
        } else if (id === pid && !u[o] && !u[o + 1] && u[o + 2] === 1 && u[o + 7] & 128) {
          let t = (u[o + 9] & 14) * 536870912 + ((u[o + 10] << 22) | ((u[o + 11] & 254) << 14) | (u[o + 12] << 7) | (u[o + 13] >> 1));
          if (lastPts !== null && t + wrap < lastPts - 4294967296) wrap += 8589934592;
          t += wrap; lastPts = t; cur = { off: off + k * P, end: off + (k + 1) * P, size: 1, pts: Math.round(t / 90 * 1000), key: false }; samples.push(cur);
        }
      }
      off += n * P;
    }
    if (pid < 0) throw new Unsupported(badType ? 'This TS holds MPEG-2/MPEG-4 video, which can\'t be decoded here.' : 'No video stream found in this TS file.');
    const read = async (s, limit = Infinity) => {
      const u = await r.get(s.off, Math.min(s.end - s.off, limit * 4)), parts = []; let len = 0;
      for (let q = lead; q + 188 <= u.length && len < limit; q += P) {
        if (u[q] !== 0x47 || ((u[q + 1] & 31) << 8 | u[q + 2]) !== pid) continue;
        let o = payload(u, q); if (o < 0) continue; if (u[q + 1] & 64) { if (q !== lead) break; o += 9 + u[o + 8]; }
        if (o < q + 188) { parts.push(u.subarray(o, q + 188)); len += q + 188 - o; }
      }
      const out = new Uint8Array(len); let w = 0; for (const x of parts) { out.set(x, w); w += x.length; } return out;
    };
    return annexb({ width: 0, height: 0, samples, container: 'MPEG-TS' }, hevc, read);
  }

  // ---- MKV / WebM -------------------------------------------------------------
  function ebml(u, o) { // element header: [id, data offset, size or -1 when unknown]
    let n = 1; while (n < 5 && !(u[o] & (0x80 >> (n - 1)))) n++;
    if (n > 4) return null;
    let id = 0; for (let i = 0; i < n; i++) id = id * 256 + u[o + i];
    o += n; let m = 1; while (m < 9 && !(u[o] & (0x80 >> (m - 1)))) m++;
    if (m > 8) return null;
    let size = u[o] & (0xff >> m), open = size === (0xff >> m); for (let i = 1; i < m; i++) { size = size * 256 + u[o + i]; open = open && u[o + i] === 255; }
    return [id, o + m, open ? -1 : size];
  }
  const uint = (u, a, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + u[a + i]; return v; };
  function* children(u, o, end) { while (o < end) { const e = ebml(u, o); if (!e) return; const stop = e[2] < 0 ? end : Math.min(end, e[1] + e[2]); yield { id: e[0], at: e[1], len: stop - e[1] }; o = stop; } }

  async function mkv(r) {
    let scale = 1e6, track = null, clock = 0; const samples = [];
    for (let off = 0; off < r.size;) {
      const h = await r.get(off, 16), e = h.length > 1 && ebml(h, 0); if (!e) break;
      const [id, head, size] = e, at = off + head;
      const block = (a, key) => { const n = ebmlLen(a[0]), rel = view(a).getInt16(n), f = a[n + 2]; if (track && (n === 1 ? a[0] & 127 : uint(a, 0, n) - (0x80 >> (n - 1)) * 256 ** (n - 1)) === track.num && at + size <= r.size) samples.push({ off: at + n + 3, size: size - n - 3, pts: Math.round((clock + rel) * scale / 1000), key: key === undefined ? !!(f & 0x80) : key }); };
      // Segment, Cluster and BlockGroup are entered, everything else is stepped over. Works for live recordings with unknown sizes.
      if (id === 0x18538067 || id === 0x1f43b675 || id === 0xa0) { off = at; continue; }
      if (size < 0) break;
      if (id === 0xe7) clock = uint(await r.get(at, size), 0, size);
      else if (id === 0xa3) block(await r.get(at, 12));
      else if (id === 0xa1) block(await r.get(at, 12), true);
      else if (id === 0xfb && samples.length) samples[samples.length - 1].key = false; // refers to another frame
      else if (id === 0x1549a966) { const u = await r.get(at, size); for (const c of children(u, 0, u.length)) if (c.id === 0x2ad7b1) scale = uint(u, c.at, c.len); }
      else if (id === 0x1654ae6b) {
        const u = (await r.get(at, size)).slice();
        for (const t of children(u, 0, u.length)) {
          if (t.id !== 0xae || track) continue; const v = { width: 0, height: 0 };
          for (const c of children(u, t.at, t.at + t.len)) {
            if (c.id === 0xd7) v.num = uint(u, c.at, c.len); if (c.id === 0x83) v.type = u[c.at]; if (c.id === 0x86) v.codec = String.fromCharCode(...u.subarray(c.at, c.at + c.len)).replace(/\0+$/, ''); if (c.id === 0x63a2) v.priv = u.slice(c.at, c.at + c.len);
            if (c.id === 0xe0) for (const d of children(u, c.at, c.at + c.len)) { if (d.id === 0xb0) v.width = uint(u, d.at, d.len); if (d.id === 0xba) v.height = uint(u, d.at, d.len); }
          }
          if (v.type === 1) track = v;
        }
      }
      off = at + size;
    }
    if (!track) throw new Unsupported('No video track in this file.');
    const { codec, priv: p, width, height } = track; let kind = 'video', config = null;
    if (codec === 'V_MPEG4/ISO/AVC' && p) config = { codec: 'avc1.' + hex(p[1]) + hex(p[2]) + hex(p[3]), description: p };
    else if (codec === 'V_MPEGH/ISO/HEVC' && p) config = { codec: hevcCodec(p, 1, 'hvc1'), description: p };
    else if (codec === 'V_VP8') config = { codec: 'vp8' };
    else if (codec === 'V_VP9') config = { codec: 'vp09.00.51.08' };
    else if (codec === 'V_AV1' && p) config = { codec: av1Codec(p) };
    else if (codec === 'V_MJPEG') { kind = 'mjpeg'; for (const s of samples) s.key = true; }
    else throw new Unsupported(`Video codec "${codec}" can't be decoded here.`);
    return { kind, config, width, height, samples, codec: config ? config.codec : 'MJPEG', container: 'MKV/WebM' };
  }
  const ebmlLen = b => { let n = 1; while (n < 8 && !(b & (0x80 >> (n - 1)))) n++; return n; };

  return { open, Unsupported };
}
if (typeof module !== 'undefined') module.exports = DemuxFactory;
