/* Simulated FPV flight + analog receiver faults. Drives the built-in demo and the accuracy tests. */
function SimFactory() {
  const N = 512, mips = [];
  function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function build() {
    const r = rng(7), base = new Float32Array(N * N);
    for (let oct = 8, amp = 0.5; oct <= N; oct *= 2, amp *= 0.72) {
      const g = Float32Array.from({ length: oct * oct }, r);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const fx = x * oct / N, fy = y * oct / N, x0 = fx | 0, y0 = fy | 0, u = fx - x0, v = fy - y0, x1 = (x0 + 1) % oct, y1 = (y0 + 1) % oct;
        base[y * N + x] += amp * ((g[y0 * oct + x0] * (1 - u) + g[y0 * oct + x1] * u) * (1 - v) + (g[y1 * oct + x0] * (1 - u) + g[y1 * oct + x1] * u) * v - 0.5);
      }
    }
    mips.push({ n: N, d: base });
    for (let n = N / 2; n >= 4; n /= 2) {
      const p = mips[mips.length - 1], d = new Float32Array(n * n);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) d[y * n + x] = (p.d[y * 2 * p.n + x * 2] + p.d[y * 2 * p.n + x * 2 + 1] + p.d[(y * 2 + 1) * p.n + x * 2] + p.d[(y * 2 + 1) * p.n + x * 2 + 1]) / 4;
      mips.push({ n, d });
    }
  }
  function tex(u, v, lod) {
    const m = mips[Math.max(0, Math.min(mips.length - 1, Math.round(lod)))], n = m.n;
    u = (u - Math.floor(u)) * n; v = (v - Math.floor(v)) * n;
    const x0 = Math.floor(u) % n, y0 = Math.floor(v) % n, a = u - Math.floor(u), b = v - Math.floor(v), x1 = (x0 + 1) % n, y1 = (y0 + 1) % n;
    return (m.d[y0 * n + x0] * (1 - a) + m.d[y0 * n + x1] * a) * (1 - b) + (m.d[y1 * n + x0] * (1 - a) + m.d[y1 * n + x1] * a) * b;
  }
  const clip = v => v < 0 ? 0 : v > 255 ? 255 : v;

  function scene(t, w, h, sharp = 0) {
    if (!mips.length) build();
    const o = new Uint8ClampedArray(w * h * 4);
    const yaw = 0.7 * Math.sin(t * 0.5) + 0.3 * Math.sin(t * 1.3 + 1), roll = 0.3 * Math.sin(t * 0.9), pitch = 0.06 * Math.sin(t * 1.1);
    const px = 3 * Math.sin(t * 0.4), pz = t * 9, alt = 3 + Math.sin(t * 0.6);
    const cr = Math.cos(roll), sr = Math.sin(roll), cy = Math.cos(yaw), sy = Math.sin(yaw);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = (x / w - 0.5) * 2.2, b = (y / h - 0.5) * 1.65, dx = a * cr - b * sr, dy = a * sr + b * cr + pitch, p = (y * w + x) * 4;
      let r, g, bl;
      const az = Math.atan(dx) + yaw, cell = Math.floor(az * 9), hgt = 0.05 + 0.12 * Math.abs(Math.sin(cell * 12.9)) * (cell % 3 ? 1 : 0.3);
      if (dy < 0.02) {
        if (-dy < hgt) { // skyline
          const k = 70 + 60 * Math.abs(Math.sin(cell * 7.7)), win = (Math.floor(az * 90) & 1) && (Math.floor(dy * 80) & 1) ? 35 : 0;
          r = k + win; g = k * 0.9 + win; bl = k * 0.85 + win * 0.6;
        } else { const c = tex(az * 0.3, dy * 0.3, 2) * 60; r = 130 + c + dy * 40; g = 165 + c + dy * 20; bl = 215 + c * 0.5; }
      } else {
        const d = alt / dy, wx = px + d * (dx * cy + sy), wz = pz + d * (cy - dx * sy);
        const lod = Math.log2(Math.max(1, d * d / alt * (1.65 / h) * N / 12)) - sharp, n = tex(wx / 12, wz / 12, lod), big = tex(wx / 90, wz / 90, 3);
        const k = 105 + n * (190 + 120 * sharp) + big * 60;
        r = k * 0.85 + big * 60; g = k; bl = k * 0.5;
      }
      o[p] = r; o[p + 1] = g; o[p + 2] = bl; o[p + 3] = 255;
    }
    return o;
  }

  /* fault: {snow: sigma, streaks: count, tear: 0..1, chroma: sigma, mono, blank, roll: fraction} */
  function corrupt(img, w, h, fault, seed) {
    const r = rng(seed), gauss = () => { let s = 0; for (let i = 0; i < 4; i++) s += r(); return (s - 2) * 1.732; };
    if (fault.blank) { for (let i = 0; i < img.length; i += 4) { img[i] = 12; img[i + 1] = 24; img[i + 2] = 170; } return img; }
    if (fault.tear) {
      const src = img.slice();
      for (let y = 0; y < h;) {
        const len = 2 + (r() * h * 0.12 | 0), hit = r() < fault.tear, s = hit ? Math.round((8 + r() * 30) * (r() < 0.5 ? -1 : 1) * w / 640) : 0;
        for (let k = 0; k < len && y < h; k++, y++) if (s) for (let x = 0; x < w; x++) {
          const q = (y * w + Math.min(w - 1, Math.max(0, x + s))) * 4, p = (y * w + x) * 4; img[p] = src[q]; img[p + 1] = src[q + 1]; img[p + 2] = src[q + 2];
        }
      }
    }
    if (fault.roll) { const s = Math.round(fault.roll * h) * w * 4, src = img.slice(); img.set(src.subarray(s)); img.set(src.subarray(0, s), img.length - s); }
    if (fault.mono) for (let i = 0; i < img.length; i += 4) img[i] = img[i + 1] = img[i + 2] = 0.3 * img[i] + 0.59 * img[i + 1] + 0.11 * img[i + 2];
    if (fault.chroma) {
      const cw = 40, ch = 60, a = Float32Array.from({ length: cw * ch }, gauss), b = Float32Array.from({ length: cw * ch }, gauss);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = (y * ch / h | 0) * cw + (x * cw / w | 0), p = (y * w + x) * 4; img[p] += a[c] * fault.chroma; img[p + 1] -= (a[c] + b[c]) * 0.3 * fault.chroma; img[p + 2] += b[c] * fault.chroma; }
    }
    if (fault.snow) for (let y = 0; y < h; y++) { let n = 0; for (let x = 0; x < w; x++) { n = n * 0.45 + gauss() * fault.snow * 0.893; const p = (y * w + x) * 4; img[p] = clip(img[p] + n); img[p + 1] = clip(img[p + 1] + n); img[p + 2] = clip(img[p + 2] + n); } }
    for (let k = 0; k < (fault.streaks || 0); k++) {
      const y = r() * h | 0, x0 = r() * w | 0, len = (0.05 + r() * 0.35) * w, v = r() < 0.6 ? 245 : 5, th = h / 240;
      for (let j = 0; j < th; j++) for (let x = x0; x < Math.min(w, x0 + len); x++) { const p = (Math.min(h - 1, y + j) * w + x) * 4; img[p] = img[p + 1] = img[p + 2] = v; }
    }
    return img;
  }

  const FPS = 30, SECONDS = 20;
  // Same flight, three receivers: link margin fades with distance; each receiver copes differently.
  const DEMO = [
    { name: 'Demo: diversity receiver', gain: 6, seed: 11, offset: 0 },
    { name: 'Demo: single receiver', gain: 0, seed: 22, offset: 1.4 },
    { name: 'Demo: budget receiver', gain: -4, seed: 33, offset: 0.6, blankOut: true },
  ];
  function demoFrame(k, i, w, h) {
    const c = DEMO[k], t = i / FPS + c.offset, img = scene(t, w, h);
    const m = 9 + c.gain + 7 * Math.sin(t * 0.45 + 1) + 4 * Math.sin(t * 1.7 + c.seed) + 3 * Math.sin(t * 4.1 + c.seed * 2);
    const bad = 1 / (1 + Math.exp((m - 3) / 2.2)), r = rng(c.seed * 1000 + i);
    return corrupt(img, w, h, { snow: 2 + 70 * bad * bad, streaks: bad > 0.15 ? r() * 26 * bad | 0 : 0, tear: bad > 0.55 && r() < 0.6 ? bad * 0.5 : 0, chroma: bad * 40, mono: bad > 0.8, blank: c.blankOut && bad > 0.93 }, c.seed * 7919 + i);
  }
  return { scene, corrupt, demoFrame, DEMO, FPS, SECONDS, rng };
}
if (typeof module !== 'undefined') module.exports = SimFactory;
