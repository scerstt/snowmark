// node test/sync.js: end-to-end on the demo receivers, checking the recovered time offsets.
const E = require('./engines.js'), S = require('../ui/js/sim.js')(), C = require('../ui/js/compare.js')();
const res = S.DEMO.map((d, k) => {
  const st = E.rust(); for (let i = 0; i < S.FPS * S.SECONDS; i++) st.push(S.demoFrame(k, i, 320, 240), 320, 240, i / S.FPS); return st.finish();
});
let bad = 0; const src = res.map((r, k) => { const a = k ? C.align(res[0], r) : { offset: 0, ok: true, c: 1 }, want = -S.DEMO[k].offset, ok = a.ok && Math.abs(a.offset - want) < 0.04; if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', S.DEMO[k].name, 'offset', a.offset.toFixed(3), 'want', want, 'match', a.c.toFixed(2)); return { r, offset: a.offset, rate: a.rate || 1 }; });
// a different flight must not be reported as synced
const other = { ...res[0], thumbs: Float32Array.from(res[0].thumbs, (_, i) => 100 + 60 * Math.sin(i % 108 * 0.7 + (i / 108 | 0) * 0.013 * (1 + i % 7))) };
const x = C.align(res[0], other); if (x.ok) bad++; console.log(x.ok ? 'FAIL' : 'ok  ', 'unrelated clip rejected, match', x.c.toFixed(2));
const st = C.stats(src, true, 1.4, 18); st.per.forEach((p, k) => console.log(S.DEMO[k].name, Object.entries(p).map(([a, b]) => a + ' ' + (Array.isArray(b) ? b.map(v => v.toFixed(1)).join('/') : b.toFixed(1))).join('  ')));
if (!(st.per[0].mean > st.per[1].mean && st.per[1].mean > st.per[2].mean)) { bad++; console.log('FAIL ranking'); }
process.exit(bad ? 1 : 0);
