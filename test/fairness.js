// node test/fairness.js [case]: ways a source could win without having the better picture. All use the same flight.
const E = require('./engines.js'), S = require('../ui/js/sim.js')(), C = require('../ui/js/compare.js')(), W = 320, H = 240;
const noisy = t => t >= 8 && t < 12;
function record({ rate = 1, drop = false, contrast = 1, bad = 60, secs = 20, soft = false, from = 0, other = false, pause = null }) {
  const s = E.rust();
  for (let i = 0; i < secs * 30; i++) {
    const t = i / 30; if (drop && noisy(t)) continue; if (pause && t >= pause[0] && t < pause[0] + pause[1]) continue;
    let img = S.corrupt(S.scene((t + from) * rate, W, H), W, H, noisy(t) ? { snow: bad } : { snow: 3 }, i);
    if (contrast !== 1) for (let p = 0; p < img.length; p++) if ((p & 3) !== 3) img[p] = 128 + (img[p] - 128) * contrast;
    if (soft) img = blur(img);
    if (other) mirror(img);
    s.push(img, W, H, pause && t >= pause[0] ? t - pause[1] : t);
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
  'different lengths share the right section'() {
    // On the flight's clock: 0-20, 3-20 and 1-16 seconds.
    const r = [{}, { from: 3, secs: 17 }, { from: 1, secs: 15 }].map(o => record(o).r), fit = C.lineUp(r), ok = fit.ref === 0 && fit.matched === 2;
    if (!ok) return [false, JSON.stringify(fit)];
    const at = (i, t) => i ? (t - fit.syncs[i].offset) / fit.syncs[i].rate : t, c = C.coverage(r.map((x, i) => ({ from: at(i, 0), to: at(i, x.t[x.t.length - 1] + 1 / 30) })));
    return [near(c.from, 3, 0.05) && near(c.to, 16, 0.05) && !c.limit, `shared ${c.from.toFixed(2)} to ${c.to.toFixed(2)} s, want 3 to 16`];
  },
  'an odd first recording is not the reference'() {
    const fit = C.lineUp([record({ other: true, from: 60 }), record({}), record({ from: 2, secs: 18, bad: 90 })].map(x => x.r));
    return [fit.ref === 1 && !fit.syncs[0].ok && fit.syncs[2].ok && near(fit.syncs[2].offset, -2, 0.04), `reference is number ${fit.ref + 1}, first one ${fit.syncs[0] && fit.syncs[0].ok ? 'matched' : 'left out'}`];
  },
  'short clips are named'() {
    const s = (from, to) => ({ from, to }), say = (...a) => { const c = C.coverage(a); return c.limit ? c.limit.who.slice().sort().join('+') + ':' + c.limit.length : 'none'; };
    const got = [say(s(0, 300), s(5, 300), s(100, 120)), say(s(0, 300), s(100, 120), s(5, 300), s(101, 121)), say(s(0, 300), s(1, 299), s(2, 301)), say(s(0, 300), s(0, 20)), say(s(0, 100), s(0, 100), s(200, 300))];
    return [got.join(' ') === '2:295 1+3:295 none none 2:100', got.join(', ')];
  },
  'a paused recorder is brought back into step'() {
    // The second recorder stops for 1.5 s during the breakup and carries on as if nothing happened. Try it both ways round.
    const full = record({}).r, cut = record({ pause: [9, 1.5] }).r, out = [];
    for (const list of [[full, cut], [cut, full]]) {
      const fit = C.lineUp(list), whole = list.indexOf(full), s = { r: cut, ...fit.syncs[1 - whole] }; if (fit.ref !== whole || !s.steps) return [false, `reference ${fit.ref}, want ${whole}, ${JSON.stringify(s.steps)}`];
      const err = Math.max(...[2, 6, 14, 18].map(t => Math.abs(C.toOwn(s, t) - (t < 9 ? t : t - 1.5)))), p = C.stats([{ r: full, offset: 0, rate: 1 }, s], true, 0, 20).per;
      out.push([err, p[1].missing, p[1].mean - p[0].mean]);
    }
    return [out.every(([e, m, d]) => e < 0.05 && near(m, 1.5, 0.1) && d < 1), out.map(([e, m, d]) => `out by ${(e * 1000).toFixed(0)} ms, ${m.toFixed(2)} s missing, score ${d.toFixed(1)}`).join(' / ')];
  },
  'no drift is invented'() { const a = record({}), al = C.align(a.r, record({ bad: 90 }).r); return [al.ok && al.rate === 1 && Math.abs(al.offset) < 0.02, `rate ${al.rate}, offset ${al.offset.toFixed(3)}`]; },
};
const blur = (img, r = 1) => { const o = img.slice(); for (let y = r; y < H - r; y++) for (let x = r; x < W - r; x++) for (let k = 0; k < 3; k++) { let s = 0; for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) s += img[((y + j) * W + x + i) * 4 + k]; o[(y * W + x) * 4 + k] = s / (2 * r + 1) ** 2; } return o; };
// Another flight: different scenery, seen the other way round.
function mirror(img) { const p = new Uint32Array(img.buffer, img.byteOffset, W * H); for (let y = 0; y < H; y++) p.subarray(y * W, y * W + W).reverse(); }
function level(contrast) {
  const a = record({}), b = record({ contrast }), raw = C.stats([a, b], true, 0, 20).per[1].mean, g = C.rendering(a, b).gain; b.r = b.s.finish(true, g);
  const p = C.stats([a, b], true, 0, 20).per; return [near(g, contrast, 0.04) && near(p[0].mean, p[1].mean, 1), `contrast ${contrast} measured ${g.toFixed(2)}, score ${raw.toFixed(1)} -> ${p[1].mean.toFixed(1)}, fair ${p[0].mean.toFixed(1)}`];
}
let bad = 0; Object.entries(cases).forEach(([n, f], i) => { if (process.argv[2] !== undefined && +process.argv[2] !== i) return; const [ok, d] = f(); if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + n + ': ' + d); });
process.exit(bad ? 1 : 0);
