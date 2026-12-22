// node test/fairness.js [case]: ways a source could win without having the better picture. All use the same flight.
const E = require('./engines.js'), S = require('../ui/js/sim.js')(), C = require('../ui/js/compare.js')(), W = 320, H = 240;
const noisy = t => t >= 8 && t < 12;
function record({ rate = 1, drop = false, contrast = 1, bad = 60, secs = 20, soft = false }) {
  const s = E.rust();
  for (let i = 0; i < secs * 30; i++) {
    const t = i / 30; if (drop && noisy(t)) continue;
    let img = S.corrupt(S.scene(t * rate, W, H), W, H, noisy(t) ? { snow: bad } : { snow: 3 }, i);
    if (contrast !== 1) for (let p = 0; p < img.length; p++) if ((p & 3) !== 3) img[p] = 128 + (img[p] - 128) * contrast;
    if (soft) img = blur(img);
    s.push(img, W, H, t);
  }
  return { s, r: s.finish(), offset: 0, rate: 1 };
}
const near = (a, b, d) => Math.abs(a - b) <= d;
const cases = {
  'dropping frames during breakup does not help'() { const a = record({}), b = record({ drop: true }), p = C.stats([a, b], true, 0, 20).per; return [p[1].mean < p[0].mean && near(p[1].missing, 4, 0.2), `records it ${p[0].mean.toFixed(1)}, drops it ${p[1].mean.toFixed(1)}, missing ${p[1].missing.toFixed(1)} s`]; },
  'low contrast does not help'() { return level(0.7); },
  'high contrast does not hurt'() { return level(1.3); },
  'blur does not help much'() { const a = record({}), b = record({ soft: true }), raw = C.stats([a, b], true, 0, 20).per[1].mean, g = C.rendering(a, b).gain; b.r = b.s.finish(true, g); const p = C.stats([a, b], true, 0, 20).per, left = p[1].mean - p[0].mean; return [g < 0.75 && left < 7 && left < (raw - p[0].mean) * 0.6 && left > -1, `detail ${g.toFixed(2)}, score ${raw.toFixed(1)} -> ${p[1].mean.toFixed(1)}, fair ${p[0].mean.toFixed(1)}`]; },
  'clock drift is found'() { const a = record({ secs: 40 }), b = record({ rate: 1.004, secs: 40 }), al = C.align(a.r, b.r), worst = Math.max(...[1, 20, 38].map(t => Math.abs(t * al.rate + al.offset - t / 1.004))); return [al.ok && worst < 0.035, `rate ${al.rate.toFixed(4)} (true ${(1 / 1.004).toFixed(4)}), furthest out ${(worst * 1000).toFixed(0)} ms`]; },
  'no drift is invented'() { const a = record({}), al = C.align(a.r, record({ bad: 90 }).r); return [al.ok && al.rate === 1 && Math.abs(al.offset) < 0.02, `rate ${al.rate}, offset ${al.offset.toFixed(3)}`]; },
};
const blur = (img, r = 1) => { const o = img.slice(); for (let y = r; y < H - r; y++) for (let x = r; x < W - r; x++) for (let k = 0; k < 3; k++) { let s = 0; for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) s += img[((y + j) * W + x + i) * 4 + k]; o[(y * W + x) * 4 + k] = s / (2 * r + 1) ** 2; } return o; };
function level(contrast) {
  const a = record({}), b = record({ contrast }), raw = C.stats([a, b], true, 0, 20).per[1].mean, g = C.rendering(a, b).gain; b.r = b.s.finish(true, g);
  const p = C.stats([a, b], true, 0, 20).per; return [near(g, contrast, 0.04) && near(p[0].mean, p[1].mean, 1), `contrast ${contrast} measured ${g.toFixed(2)}, score ${raw.toFixed(1)} -> ${p[1].mean.toFixed(1)}, fair ${p[0].mean.toFixed(1)}`];
}
let bad = 0; Object.entries(cases).forEach(([n, f], i) => { if (process.argv[2] !== undefined && +process.argv[2] !== i) return; const [ok, d] = f(); if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + n + ': ' + d); });
process.exit(bad ? 1 : 0);
