/* Lines sources up in time and turns per-frame scores into statistics. */
function CompareFactory() {
  const TH = 108;
  // Coarse picture signature on a regular time grid; subtracting the clip's average removes OSD and vignetting.
  const GAP = 0.25; // a hole in the recording longer than this means the picture was missing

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
    return { offset: best.lag / F, rate: 1, c: best.c, ok, ...(ok ? follow(ref, other, best.lag / F) : {}) };
  }

  const med = v => v.slice().sort((p, q) => p - q)[v.length >> 1];
  /* Follows the offset through the flight. Two things move it: clocks running at different speeds slide it steadily, and a
   * recorder that stops for a moment (many do when the signal drops out) makes it jump. The best path through "how well does
   * each second match at each offset" is found first, then described as one clock rate plus a few steps. */
  function follow(ref, other, start) {
    const F = 20, R = 8 * F, L = 2 * R + 1, a = signature(ref, F), b = signature(other, F), base = Math.round(start * F) - R, W = Math.floor(a.n / F); if (W < 6) return {};
    const fit = new Float32Array(W * L), live = new Uint8Array(W * L), from = new Int16Array(W * L), JUMP = 3, SLIDE = 0.1;
    for (let w = 0; w < W; w++) for (let l = 0; l < L; l++) { const x = lagScore(a, b, base + l, 1, w * F, w * F + F); live[w * L + l] = x.n; fit[w * L + l] = x.n ? x.c * x.n / F : 0; }
    let best = fit.slice(0, L);
    for (let w = 1; w < W; w++) {
      const next = new Float32Array(L); let top = 0; for (let l = 1; l < L; l++) if (best[l] > best[top]) top = l;
      for (let l = 0; l < L; l++) {
        let v = best[l], p = l; for (let d = -2; d <= 2; d++) { const q = l + d; if (d && q >= 0 && q < L && best[q] - SLIDE * Math.abs(d) > v) { v = best[q] - SLIDE * Math.abs(d); p = q; } }
        if (best[top] - JUMP > v) { v = best[top] - JUMP; p = top; } next[l] = v + fit[w * L + l]; from[w * L + l] = p;
      }
      best = next;
    }
    const path = new Int16Array(W); path[W - 1] = best.indexOf(Math.max(...best)); for (let w = W - 1; w > 0; w--) path[w - 1] = from[w * L + path[w]];
    const pts = []; // [time, offset], with the offset refined between grid steps
    for (let w = 0; w < W; w++) {
      const l = path[w], k = w * L + l; if (live[k] < F * 0.4 || fit[k] * F / live[k] < 0.6) continue;
      const near = d => { let v = 0; for (let q = Math.max(0, w - 1); q <= Math.min(W - 1, w + 1); q++) if (Math.abs(path[q] - l) <= 2) v += fit[q * L + l + d]; return v; };
      let fine = 0; if (l > 0 && l < L - 1) { const p = near(-1), q = near(0), r = near(1), bend = p - 2 * q + r; if (bend < 0) fine = Math.max(-1, Math.min(1, (p - r) / (2 * bend))); }
      pts.push([w + 0.5, (base + l + fine) / F]);
    }
    if (pts.length < 5) return {};
    const slope = (p, least, most) => { const v = []; for (let x = 0; x < p.length; x++) for (let y = x + 1; y < p.length; y++) { const d = p[y][0] - p[x][0]; const c = p[y][1] - p[x][1]; if (d >= least && d <= most && Math.abs(c) < 0.02 * d + 0.05) v.push(c / d); /* anything faster is a jump, not a clock */ } return v.length ? med(v) : 0; };
    const STEP = 0.12, split = m => {
      const segs = []; let cur = [];
      pts.forEach((p, x) => {
        const r = q => q[1] - m * q[0];
        if (cur.length) { const here = med(cur.slice(-7).map(r)); if (Math.abs(r(p) - here) > STEP && Math.abs(med(pts.slice(x, x + 3).map(r)) - here) > STEP) { segs.push(cur); cur = []; } }
        cur.push(p);
      });
      segs.push(cur); const out = [];
      for (const s of segs) { if (s.length < 3) continue; const o = med(s.map(p => p[1] - m * p[0])), last = out[out.length - 1]; if (last && Math.abs(last.o - o) < STEP) { last.p.push(...s); last.o = med(last.p.map(p => p[1] - m * p[0])); } else out.push({ p: s.slice(), o }); }
      return out;
    };
    let m = slope(pts, 4, 20), segs = split(m); if (!segs.length) return {};
    const long = segs.reduce((x, y) => y.p.length > x.p.length ? y : x).p, width = long[long.length - 1][0] - long[0][0];
    if (width > 8) m = slope(long, width * 0.4, width);
    // Ignore a slide too small to matter, or too fast to be a clock.
    if (Math.abs(m) * (pts[pts.length - 1][0] - pts[0][0]) < 0.05 || Math.abs(m) > 0.02) m = 0;
    segs = split(m); if (!segs.length) return {};
    if (segs.length === 1) return m ? { offset: segs[0].o, rate: 1 + m } : {};
    const steps = segs.map((s, k) => {
      if (!k) return { at: -Infinity, offset: s.o, gap: 0 };
      const t1 = segs[k - 1].p[segs[k - 1].p.length - 1][0], t2 = s.p[0][0], gap = Math.max(0, segs[k - 1].o - s.o); // the offset fell: this recorder skipped that much
      return { at: Math.max(t1, (t1 + t2 - gap) / 2), offset: s.o, gap };
    });
    return { offset: steps[0].offset, rate: 1 + m, steps };
  }

  /* A source's own time for a moment on the reference's clock, and the other way round. */
  const stepAt = (s, t) => { let k = 0; while (k + 1 < s.steps.length && s.steps[k + 1].at <= t) k++; return s.steps[k]; };
  const toOwn = (s, t) => t * s.rate + (s.steps ? stepAt(s, t).offset : s.offset);
  const skipped = (s, t) => { if (!s.steps) return false; const p = stepAt(s, t); return p.gap > 0 && t < p.at + p.gap; };
  function toRef(s, u) {
    if (!s.steps) return (u - s.offset) / s.rate;
    for (let k = 0; k < s.steps.length; k++) { const end = k + 1 < s.steps.length ? s.steps[k + 1].at : Infinity, t = (u - s.steps[k].offset) / s.rate; if (t < end) return Math.max(t, s.steps[k].at + s.steps[k].gap); }
  }

  /* How strongly `s` renders the picture compared with `ref`. Static is measured in the same fine band as detail, so
   * whatever blur, low contrast, sharpening or resizing did to the detail, it did to the static too.
   * Falls back to plain contrast when there is too little detail to go by, and null when nothing is comparable. */
  function rendering(ref, s) {
    let a = 0, b = 0, n = 0; const end = ref.r.t[ref.r.t.length - 1];
    for (let t = 0; t <= end; t += 0.1) {
      const u = toOwn(s, t); if (u < 0 || u > s.r.t[s.r.t.length - 1]) continue;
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
      const u = toOwn(s, t); if (u < 0 || u > s.r.t[s.r.t.length - 1]) continue;
      const i = nearest(ref.r.t, t), k = nearest(s.r.t, u); if (ref.r.score[i] < 80 || s.r.score[k] < 80) continue;
      const a = spread(ref.r, i), b = spread(s.r, k); if (a > 8 && b > 4) out.push(b / a);
    }
    return out.length < 10 ? null : Math.min(2, Math.max(0.5, out.sort((a, b) => a - b)[out.length >> 1]));
  }

  const nearest = (t, x) => { let a = 0, b = t.length - 1; while (a < b) { const m = (a + b) >> 1; if (t[m] < x) a = m + 1; else b = m; } return a && x - t[a - 1] <= t[a] - x ? a - 1 : a; };

  /* sources: [{r, offset, rate}], from/to on the reference clock.
   * Everything is measured on one shared clock: at each moment, every source is judged by the frame it was showing then.
   * Averaging each file's own frames instead would reward a recorder that skips frames whenever the picture breaks up. */
  function stats(sources, synced, from, to, gapIsLoss = true) {
    const step = 1 / Math.min(60, Math.max(...sources.map(s => (s.r.t.length - 1) / s.r.t[s.r.t.length - 1])));
    const n = Math.max(1, Math.floor((to - from) / step + 1e-6)), times = Float64Array.from({ length: n }, (_, i) => from + (i + 0.5) * step);
    const wins = sources.map(() => 0); let ties = 0;
    const shown = sources.map(s => { // index of the frame on screen: -1 outside the recording, -2 in a hole
      const o = new Int32Array(n).fill(-1), T = s.r.t, end = T[T.length - 1] + step;
      for (let i = 0; i < n; i++) { const t = toOwn(s, times[i]); if (t < -step || t > end) continue; if (gapIsLoss && skipped(s, times[i])) { o[i] = -2; continue; } const k = nearest(T, t), next = t >= T[k] ? k + 1 : k; o[i] = gapIsLoss && next > 0 && next < T.length && T[next] - T[next - 1] > GAP && t - T[next - 1] > step ? -2 : k; }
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
    // Time the reference itself skipped can't be shown on its clock. If it skipped some, use the recording that shows that best.
    const lost = f => f.syncs.map(s => s && s.ok && s.steps ? s.steps.reduce((a, p, k) => a + (k ? Math.max(0, p.offset - s.steps[k - 1].offset) : 0), 0) : 0), now = lost(best), most = Math.max(...now);
    if (most > GAP) {
      const ref = now.indexOf(most), syncs = results.map((r, i) => i === ref ? null : align(results[ref], r)), next = { ref, syncs, matched: syncs.filter(s => s && s.ok).length };
      if (next.matched >= best.matched && Math.max(...lost(next)) < most) best = next;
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
  return { toOwn, toRef, skipped, align, lineUp, coverage, rendering, stats, nearest, GAP };
}
if (typeof module !== 'undefined') module.exports = CompareFactory;
