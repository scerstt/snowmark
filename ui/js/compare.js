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
  function lagScore(a, b, lag, every = 1, lo = 0, hi = Infinity) { // b index = a index + lag
    let sum = 0, n = 0;
    for (let i = Math.max(lo, 0, -lag); i < Math.min(a.n, hi) && i + lag < b.n; i += every) {
      if (!a.live[i] || !b.live[i + lag]) continue;
      let c = 0; const p = i * TH, q = (i + lag) * TH; for (let j = 0; j < TH; j++) c += a.s[p + j] * b.s[q + j];
      sum += c; n++;
    }
    return { c: n ? sum / n : -1, n: n * every };
  }
  /* t(other) = t(ref) * rate + offset. The rate differs from 1 when the two recorders' clocks run at different speeds. */
  function align(ref, other) {
    const dur = Math.max(ref.t[ref.t.length - 1], other.t[other.t.length - 1]), hz = dur > 900 ? 2 : dur > 240 ? 4 : 10;
    const a = signature(ref, hz), b = signature(other, hz), need = Math.max(Math.min(3 * hz, Math.min(a.n, b.n) * 0.5), Math.min(a.n, b.n) * 0.25);
    const all = [];
    for (let lag = -a.n + 1; lag < b.n; lag++) { const x = lagScore(a, b, lag); if (x.n >= need) all.push({ lag, c: x.c }); }
    if (!all.length) return { offset: 0, rate: 1, ok: false, c: 0 };
    all.sort((x, y) => y.c - x.c);
    const F = 60, fa = signature(ref, F), fb = signature(other, F), every = Math.max(1, Math.floor(fa.n / 1200)); let best = { c: -1, lag: 0 };
    const tried = new Set();
    for (const s of all.slice(0, 4)) for (let l = Math.round((s.lag - 1) / hz * F); l <= Math.round((s.lag + 1) / hz * F); l++) { if (tried.has(l)) continue; tried.add(l); const x = lagScore(fa, fb, l, every); if (x.c > best.c) best = { c: x.c, lag: l }; }
    const rival = all.find(x => Math.abs(x.lag / hz - best.lag / F) > 1.5);
    const ok = best.c > 0.45 && (!rival || best.c - rival.c > 0.08);
    return { offset: best.lag / F, rate: 1, c: best.c, ok, ...(ok ? drift(fa, fb, best.lag, F) : {}) };
  }

  // Finds the best offset separately in several stretches of the flight. If those offsets slide steadily, the clocks differ.
  function drift(a, b, lag, F) {
    const lo = Math.max(0, -lag), hi = Math.min(a.n, b.n - lag), len = Math.min(15 * F, Math.floor((hi - lo) / 4)); if (len < 3 * F) return {};
    const count = Math.min(10, Math.floor((hi - lo) / len)), pts = [];
    for (let k = 0; k < count; k++) {
      const from = Math.round(lo + k * (hi - lo - len) / (count - 1)); let best = { c: -1 };
      for (let l = lag - F; l <= lag + F; l++) { const x = lagScore(a, b, l, 3, from, from + len); if (x.n > len * 0.4 && x.c > best.c) best = { c: x.c, l }; }
      if (best.c > 0.6) pts.push([(from + len / 2) / F, best.l / F]);
    }
    if (pts.length < 4) return {};
    const med = v => v.sort((p, q) => p - q)[v.length >> 1], slopes = []; pts.forEach((p, i) => pts.slice(i + 1).forEach(q => slopes.push((q[1] - p[1]) / (q[0] - p[0]))));
    const m = med(slopes), o = med(pts.map(p => p[1] - m * p[0])), spread = med(pts.map(p => Math.abs(p[1] - m * p[0] - o)));
    // Ignore slides too small to matter or too ragged to be a clock.
    return Math.abs(m) * (hi - lo) / F > 0.05 && Math.abs(m) < 0.02 && spread < 0.03 ? { offset: o, rate: 1 + m } : {};
  }

  /* How strongly `s` renders the picture compared with `ref`. Static is measured in the same fine band as detail, so
   * whatever blur, low contrast, sharpening or resizing did to the detail, it did to the static too.
   * Falls back to plain contrast when there is too little detail to go by, and null when nothing is comparable. */
  function rendering(ref, s) {
    let a = 0, b = 0, n = 0; const end = ref.r.t[ref.r.t.length - 1];
    for (let t = 0; t <= end; t += 0.1) {
      const u = t * s.rate + s.offset; if (u < 0 || u > s.r.t[s.r.t.length - 1]) continue;
      const i = nearest(ref.r.t, t), k = nearest(s.r.t, u); if (ref.r.score[i] < 90 || s.r.score[k] < 90) continue;
      a += ref.r.detail[i]; b += s.r.detail[k]; n++;
    }
    const contrastGain = contrast(ref, s);
    if (n >= 10 && a / n > 0.8) return { gain: Math.min(1.9, Math.max(0.25, b / a)), detail: b / a, contrast: contrastGain };
    return contrastGain ? { gain: Math.min(1.9, contrastGain), detail: null, contrast: contrastGain } : null;
  }

  /* Contrast of `s` relative to `ref`, from moments where both pictures are clean. Null if there are too few. */
  function contrast(ref, s) {
    const out = [], end = ref.r.t[ref.r.t.length - 1], spread = (r, k) => { let m = 0, v = 0; for (let j = 0; j < TH; j++) m += r.thumbs[k * TH + j] / TH; for (let j = 0; j < TH; j++) v += (r.thumbs[k * TH + j] - m) ** 2; return Math.sqrt(v / TH); };
    for (let t = 0; t <= end; t += 0.2) {
      const u = t * s.rate + s.offset; if (u < 0 || u > s.r.t[s.r.t.length - 1]) continue;
      const i = nearest(ref.r.t, t), k = nearest(s.r.t, u); if (ref.r.score[i] < 80 || s.r.score[k] < 80) continue;
      const a = spread(ref.r, i), b = spread(s.r, k); if (a > 8 && b > 4) out.push(b / a);
    }
    return out.length < 10 ? null : Math.min(2, Math.max(0.5, out.sort((a, b) => a - b)[out.length >> 1]));
  }

  const nearest = (t, x) => { let a = 0, b = t.length - 1; while (a < b) { const m = (a + b) >> 1; if (t[m] < x) a = m + 1; else b = m; } return a && x - t[a - 1] <= t[a] - x ? a - 1 : a; };

  const GAP = 0.25; // a hole in the recording longer than this means the picture was missing

  /* sources: [{r, offset, rate}], from/to on the reference clock.
   * Everything is measured on one shared clock: at each moment, every source is judged by the frame it was showing then.
   * Averaging each file's own frames instead would reward a recorder that skips frames whenever the picture breaks up. */
  function stats(sources, synced, from, to, gapIsLoss = true) {
    const step = 1 / Math.min(60, Math.max(...sources.map(s => (s.r.t.length - 1) / s.r.t[s.r.t.length - 1])));
    const n = Math.max(1, Math.floor((to - from) / step + 1e-6)), times = Float64Array.from({ length: n }, (_, i) => from + (i + 0.5) * step);
    const wins = sources.map(() => 0); let ties = 0;
    const shown = sources.map(s => { // index of the frame on screen: -1 outside the recording, -2 in a hole
      const o = new Int32Array(n).fill(-1), T = s.r.t, end = T[T.length - 1] + step;
      for (let i = 0; i < n; i++) { const t = times[i] * s.rate + s.offset; if (t < -step || t > end) continue; const k = nearest(T, t), next = t >= T[k] ? k + 1 : k; o[i] = gapIsLoss && next > 0 && next < T.length && T[next] - T[next - 1] > GAP && t - T[next - 1] > step ? -2 : k; }
      return o;
    });
    const rows = sources.map((s, k) => Float32Array.from(shown[k], f => f === -1 ? NaN : f === -2 ? 0 : s.r.score[f]));
    if (synced && sources.length > 1) for (let i = 0; i < n; i++) {
      let b = -1, v = -1, second = -1; rows.forEach((r, k) => { if (r[i] > v) { second = v; v = r[i]; b = k; } else if (r[i] > second) second = r[i]; });
      if (v - second >= 2) wins[b]++; else ties++;
    }
    const per = sources.map((s, k) => {
      const idx = []; for (let i = 0; i < n; i++) if (shown[k][i] !== -1) idx.push(i);
      const N = idx.length; if (!N) return null;
      const row = rows[k], frame = i => shown[k][i], sorted = Float32Array.from(idx, i => row[i]).sort(), avg = f => { let a = 0; for (const i of idx) a += f(i); return a / N; };
      let run = null, longest = 0, longestAt = null, low = idx[0], gaps = 0; const bands = [0, 0, 0, 0];
      for (const i of idx) {
        const v = row[i]; bands[v >= 95 ? 0 : v >= 80 ? 1 : v >= 50 ? 2 : 3] += 100 / N; if (v < row[low]) low = i; if (frame(i) === -2) gaps++;
        if (v >= 50) { run = null; continue; }
        if (run === null) run = i;
        const len = (i - run + 1) * step; if (len > longest) { longest = len; longestAt = from + run * step; }
      }
      return {
        frames: new Set(idx.map(frame).filter(f => f >= 0)).size, mean: avg(i => row[i]), median: sorted[N >> 1], worst: sorted[Math.floor(N * 0.05)],
        intact: 100 * avg(i => row[i] >= 95), broken: 100 * avg(i => row[i] < 50), lost: 100 * avg(i => frame(i) < 0 || s.r.flags[frame(i)] & 3 ? 1 : 0), missing: gaps * step,
        longest, longestAt, bands, lowest: row[low], lowestAt: times[low], detail: avg(i => frame(i) < 0 ? 0 : s.r.detail[frame(i)]),
        parts: s.r.parts.map((p, q) => 100 * avg(i => frame(i) < 0 ? (q === 4 ? 1 : 0) : p[frame(i)])), wins: 100 * wins[k] / n,
      };
    });
    return { per, times, rows, ties: 100 * ties / n, step };
  }
  /* Lines every recording up with one of them. That is the first, unless most of the others don't match it:
   * then the first is probably the odd one out, and the recording that matches the most others is used instead. */
  function lineUp(results) {
    const n = results.length, tried = new Set(); let best = null;
    for (let ref = 0; ref < n; ref++) {
      if (tried.has(ref)) continue;
      const syncs = results.map((r, i) => i === ref ? null : align(results[ref], r)), matched = syncs.filter(s => s && s.ok).length;
      tried.add(ref); syncs.forEach((s, i) => { if (s && s.ok) tried.add(i); }); // the same group would only be found again
      if (!best || matched > best.matched) best = { ref, syncs, matched };
      if (best.matched * 2 >= n - 1) break;
    }
    return best;
  }

  /* spans: [{from, to}] on one clock. Returns the section they all cover and, if a few recordings are cutting it
   * short, which ones (`limit.who`) and how much the rest would share without them (`limit.length`). */
  function coverage(spans) {
    const shared = list => ({ from: Math.max(...list.map(s => s.from)), to: Math.min(...list.map(s => s.to)) }), all = shared(spans), now = Math.max(0, all.to - all.from);
    const order = spans.map((_, i) => i).sort((a, b) => (spans[a].to - spans[a].from) - (spans[b].to - spans[b].from));
    const groups = [...order.map(i => [i]), ...order.map((_, k) => order.slice(0, k + 1)).slice(1)].filter(g => spans.length - g.length >= 2);
    let limit = null;
    for (const who of groups) {
      const s = shared(spans.filter((_, i) => !who.includes(i))), length = s.to - s.from;
      if (length - now < Math.max(5, now * 0.25)) continue;
      if (!limit || who.length < limit.who.length || (who.length === limit.who.length && length > limit.length)) limit = { who, length };
    }
    return { ...all, limit };
  }
  return { align, lineUp, coverage, rendering, stats, nearest, GAP };
}
if (typeof module !== 'undefined') module.exports = CompareFactory;
