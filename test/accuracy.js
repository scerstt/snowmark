// node test/accuracy.js [shard/of]: scores simulated footage with known faults and checks the results make sense.
const E = require('./engines.js'), S = require('../ui/js/sim.js')();
const W = 640, H = 480;
const rows = r => Array.from(r.t, (t, i) => ({ t, score: r.score[i], detail: r.detail[i], parts: r.parts.map(p => p[i]), blank: !!(r.flags[i] & 1), frozen: !!(r.flags[i] & 2), noColour: !!(r.flags[i] & 4) }));
const PARITY = 0.5; // largest allowed difference from the reference engine on any frame, in points
function run(fault, { n = 12, t0 = 2, still = false, w = W, h = H, only = null, sharp = 0, speed = 1, repeat = 1 } = {}) {
  const st = E.rust(), ref = E.reference(); let ms = 0, msRef = 0;
  for (let i = 0; i < n; i++) {
    const f = only && !only(i) ? {} : typeof fault === 'function' ? fault(i) : fault;
    const img = S.corrupt(S.scene(still ? t0 : t0 + i * speed / 30, w, h, sharp), w, h, f, 100 + i);
    for (let k = 0; k < repeat; k++) { const t = (i + k / repeat) / 30, a = performance.now(); st.push(img, w, h, t); const b = performance.now(); ref.push(img, w, h, t); ms += b - a; msRef += performance.now() - b; }
  }
  const o = rows(st.finish()), q = rows(ref.finish()), mean = f => o.reduce((a, r) => a + f(r), 0) / o.length;
  return { o, score: mean(r => r.score), apart: Math.max(...o.map((r, i) => Math.abs(r.score - q[i].score))), parts: E.TYPES.map((_, k) => +(100 * mean(r => r.parts[k])).toFixed(1)), detail: mean(r => r.detail), ms: ms / n / repeat, msRef: msRef / n / repeat };
}
let fails = 0, unit = 0; const [shard, of] = (process.argv[2] || '0/1').split('/').map(Number), mine = () => unit++ % of === shard;
const show = (name, r, ok) => { if (r.apart > PARITY) ok = false; if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name.padEnd(34), r.score.toFixed(1).padStart(6), ' ', E.TYPES.map((t, k) => t + ' ' + r.parts[k]).join('  '), ' detail', r.detail.toFixed(1), ` ${r.ms.toFixed(1)}ms (was ${r.msRef.toFixed(1)})  differs ${r.apart.toFixed(3)}`); return r.score; };
const R = (name, fault, ok, o) => { if (!mine()) return; const r = run(fault, o); return show(name, r, ok(r)); };
for (const t0 of [0, 3, 6, 11]) R('clean, moving t=' + t0, {}, r => r.score > 97, { t0 });
R('clean, very busy ground', {}, r => r.score > 94, { sharp: 1 });
R('clean, busy + fast', {}, r => r.score > 90, { sharp: 1, speed: 2 });
R('snow 35 over busy ground', { snow: 35 }, r => Math.abs(r.score - run({ snow: 35 }).score) < 10, { sharp: 1 });
R('clean, hovering', {}, r => r.score > 98, { still: true });
R('clean 320x240', {}, r => r.score > 96, { w: 320, h: 240 });
let prev = 101;
if (mine()) for (const s of [5, 10, 20, 35, 60, 110]) { const x = run({ snow: s }); show('snow sigma ' + s, x, x.score < prev && x.parts[0] >= Math.max(...x.parts)); prev = x.score; }
R('snow 110 is near zero', { snow: 110 }, r => r.score < 12);
R('snow 35 hovering', { snow: 35 }, r => Math.abs(r.score - run({ snow: 35 }).score) < 8, { still: true });
R('snow 35, each frame doubled', { snow: 35 }, r => Math.abs(r.score - run({ snow: 35 }).score) < 5, { repeat: 2 });
R('10 streaks', { streaks: 10 }, r => r.score < 97.5 && r.parts[1] > 1);
R('40 streaks', { streaks: 40 }, r => r.score < 94 && r.parts[1] > 6);
R('tearing 15% of lines', { tear: 0.15 }, r => r.score < 95 && r.parts[2] > 4);
R('tearing 40% of lines', { tear: 0.4 }, r => r.score < 85 && r.parts[2] > 12);
R('chroma noise', { chroma: 40 }, r => r.score < 93 && r.parts[3] > 5);
R('colour drops out half way', i => i > 5 && i < 9 ? { mono: true } : {}, r => r.o[7].noColour && !r.o[2].noColour);
R('vertical roll', i => ({ roll: (i * 0.21) % 1 }), r => r.score < 40);
R('blue screen', { blank: true }, r => r.score === 0);
if (mine()) { const r = run({ snow: 70 }, { only: i => i === 5 }); show('single glitch hits one frame', r, r.o[5].score < 50 && r.o[4].score > 96 && r.o[6].score > 93); console.log('     ', r.o.map(x => x.score.toFixed(0)).join(' ')); }
if (mine()) { const st = E.rust(); for (let i = 0; i < 40; i++) st.push(S.scene(i < 15 ? i / 30 : 0.5, W, H), W, H, i / 30); const o = rows(st.finish()); const ok = o[39].frozen && !o[10].frozen; if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + 'freeze after motion counts as lost'); }
console.log(fails ? fails + ' failed' : 'all passed'); process.exit(fails ? 1 : 0);
