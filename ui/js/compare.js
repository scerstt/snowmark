/* Lines sources up in time and turns per-frame scores into statistics. */
function CompareFactory() {
  const TH = 108;
  // Coarse picture signature on a regular time grid; subtracting the clip's average removes OSD and vignetting.
  function signature(r, hz) {
    const end = r.t[r.t.length - 1], n = Math.max(1, Math.floor(end * hz) + 1), s = new Float32Array(n * TH), mean = new Float32Array(TH);
    let k = 0, used = 0; const live = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / hz; while (k + 1 < r.t.length && Math.abs(r.t[k + 1] - t) <= Math.abs(r.t[k] - t)) k++;
      if (r.flags[k] & 3 || r.score[k] < 8) continue; live[i] = 1; used++;
      let m = 0; for (let j = 0; j < TH; j++) m += r.thumbs[k * TH + j] / TH;
      for (let j = 0; j < TH; j++) { s[i * TH + j] = r.thumbs[k * TH + j] - m; mean[j] += s[i * TH + j]; }
    }
    for (let i = 0; i < n; i++) if (live[i]) {
      let q = 0; for (let j = 0; j < TH; j++) { const v = s[i * TH + j] -= mean[j] / used; q += v * v; }
      q = Math.sqrt(q); if (q < 4) live[i] = 0; else for (let j = 0; j < TH; j++) s[i * TH + j] /= q;
    }
    return { s, n, live };
  }
  function lagScore(a, b, lag, every = 1) { // b index = a index + lag
    let sum = 0, n = 0;
    for (let i = Math.max(0, -lag); i < a.n && i + lag < b.n; i += every) {
      if (!a.live[i] || !b.live[i + lag]) continue;
      let c = 0; const p = i * TH, q = (i + lag) * TH; for (let j = 0; j < TH; j++) c += a.s[p + j] * b.s[q + j];
      sum += c; n++;
    }
    return { c: n ? sum / n : -1, n: n * every };
  }
  /* offset: t(other) = t(ref) + offset */
  function align(ref, other) {
    const dur = Math.max(ref.t[ref.t.length - 1], other.t[other.t.length - 1]), hz = dur > 900 ? 2 : dur > 240 ? 4 : 10;
    const a = signature(ref, hz), b = signature(other, hz), need = Math.max(Math.min(3 * hz, Math.min(a.n, b.n) * 0.5), Math.min(a.n, b.n) * 0.25);
    const all = [];
    for (let lag = -a.n + 1; lag < b.n; lag++) { const x = lagScore(a, b, lag); if (x.n >= need) all.push({ lag, c: x.c }); }
    if (!all.length) return { offset: 0, ok: false, c: 0 };
    all.sort((x, y) => y.c - x.c);
    const F = 60, fa = signature(ref, F), fb = signature(other, F), every = Math.max(1, Math.floor(fa.n / 1200)); let best = { c: -1, lag: 0 };
    const tried = new Set();
    for (const s of all.slice(0, 4)) for (let l = Math.round((s.lag - 1) / hz * F); l <= Math.round((s.lag + 1) / hz * F); l++) { if (tried.has(l)) continue; tried.add(l); const x = lagScore(fa, fb, l, every); if (x.c > best.c) best = { c: x.c, lag: l }; }
    const rival = all.find(x => Math.abs(x.lag / hz - best.lag / F) > 1.5);
    return { offset: best.lag / F, c: best.c, ok: best.c > 0.45 && (!rival || best.c - rival.c > 0.08) };
  }

  const nearest = (t, x) => { let a = 0, b = t.length - 1; while (a < b) { const m = (a + b) >> 1; if (t[m] < x) a = m + 1; else b = m; } return a && x - t[a - 1] <= t[a] - x ? a - 1 : a; };

  /* sources: [{r, offset}], from/to on the reference clock. Returns stats per source, plus per-moment winners when synced. */
  function stats(sources, synced, from, to) {
    const step = 1 / Math.min(60, Math.max(...sources.map(s => (s.r.t.length - 1) / s.r.t[s.r.t.length - 1])));
    const n = Math.max(1, Math.floor((to - from) / step + 1e-6)), times = Float64Array.from({ length: n }, (_, i) => from + (i + 0.5) * step);
    const wins = sources.map(() => 0); let ties = 0;
    const rows = sources.map(s => { const o = new Float32Array(n).fill(NaN), end = s.r.t[s.r.t.length - 1] + step; for (let i = 0; i < n; i++) { const t = times[i] + s.offset; if (t >= -step && t <= end) o[i] = s.r.score[nearest(s.r.t, t)]; } return o; });
    if (synced && sources.length > 1) for (let i = 0; i < n; i++) {
      let b = -1, v = -1, second = -1; rows.forEach((r, k) => { if (r[i] > v) { second = v; v = r[i]; b = k; } else if (r[i] > second) second = r[i]; });
      if (v - second >= 2) wins[b]++; else ties++;
    }
    const per = sources.map((s, k) => {
      const t = s.r.t, idx = []; for (let i = 0; i < t.length; i++) { const x = t[i] - s.offset; if (x >= from - 1e-6 && x <= to + 1e-6) idx.push(i); }
      const N = idx.length; if (!N) return null;
      const sorted = Float32Array.from(idx, i => s.r.score[i]).sort(), avg = f => { let a = 0; for (const i of idx) a += f(i); return a / N; };
      let run = null, longest = 0, longestAt = null, low = idx[0]; const bands = [0, 0, 0, 0];
      for (const i of idx) {
        const v = s.r.score[i]; bands[v >= 95 ? 0 : v >= 80 ? 1 : v >= 50 ? 2 : 3] += 100 / N; if (v < s.r.score[low]) low = i;
        if (v >= 50) { run = null; continue; }
        if (run === null) run = t[i];
        const len = (i + 1 < t.length ? t[i + 1] : t[i] + step) - run; if (len > longest) { longest = len; longestAt = run - s.offset; }
      }
      return {
        frames: N, mean: avg(i => s.r.score[i]), median: sorted[N >> 1], worst: sorted[Math.floor(N * 0.05)],
        intact: 100 * avg(i => s.r.score[i] >= 95), broken: 100 * avg(i => s.r.score[i] < 50), lost: 100 * avg(i => s.r.flags[i] & 3 ? 1 : 0),
        longest, longestAt, bands, lowest: s.r.score[low], lowestAt: t[low] - s.offset, detail: avg(i => s.r.detail[i]), parts: s.r.parts.map(p => 100 * avg(i => p[i])), wins: 100 * wins[k] / n,
      };
    });
    return { per, times, rows, ties: 100 * ties / n, step };
  }
  return { align, stats, nearest };
}
if (typeof module !== 'undefined') module.exports = CompareFactory;
