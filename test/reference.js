/* Frame integrity analyzer. Pure JS, no DOM: runs in a worker and in Node tests.
 *
 * Every frame is reduced to 320x240 (one analog field's worth of lines) and split into
 * 40x30 blocks. Each block gets a damage value 0..1; integrity = 100 * (1 - mean damage),
 * i.e. the share of the picture that is intact.
 *
 * The central problem is telling interference from detail: grass and static are both busy.
 * Detail moves coherently from frame to frame, interference does not. So everything is
 * compared with the motion-compensated previous frame, and only what cannot be
 * explained by it counts as damage.
 */
function AnalyzerFactory() {
  const W = 320, H = 240, BW = 40, BH = 30, MW = 20, MH = 15, NB = BW * BH;
  const CW = 80, CH = 60;
  const T = {
    snowLo: 2.5, snowHi: 26,      // unexplained grain (grey levels, 0-255): visible .. unreadable
    streakLevel: 26, streakRun: 7,
    tearLo: 1.2, tearHi: 5,       // line displacement in 320-wide pixels
    barLo: 12, barHi: 50,
    chromaLo: 3, chromaHi: 22, chromaWeight: 0.35,
    colourLossWeight: 0.35, rollDamage: 0.8,
    freezeSeconds: 0.25,
  };
  const TYPES = ['static', 'streaks', 'tearing', 'colour', 'lost'];
  const clamp01 = x => x < 0 ? 0 : x > 1 ? 1 : x;

  // ---- per-frame features -------------------------------------------------
  function prepare(rgba, w, h) {
    const k = w / W;
    if ((k !== 1 && k !== 2) || h !== H * k) throw new Error('prepare expects 320x240 or 640x480');
    const Y = new Float32Array(W * H), cb = new Float32Array(CW * CH), cr = new Float32Array(CW * CH);
    const inv = 1 / (k * k);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let r = 0, g = 0, b = 0;
        for (let j = 0; j < k; j++) {
          let p = ((y * k + j) * w + x * k) * 4;
          for (let i = 0; i < k; i++, p += 4) { r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2]; }
        }
        r *= inv; g *= inv; b *= inv;
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        Y[y * W + x] = l;
        const c = (y >> 2) * CW + (x >> 2);
        cb[c] += (b - l) * 0.564 / 16; cr[c] += (r - l) * 0.713 / 16;
      }
    }
    const hp = grainBand(Y), hcb = highpass(cb, CW, CH), hcr = highpass(cr, CW, CH);
    const S = new Float32Array(160 * 120);
    for (let y = 0; y < 120; y++) for (let x = 0; x < 160; x++) {
      const p = y * 2 * W + x * 2;
      S[y * 160 + x] = (Y[p] + Y[p + 1] + Y[p + W] + Y[p + W + 1]) * 0.25;
    }
    const thumb = new Float32Array(12 * 9), rows = new Float32Array(H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = Y[y * W + x]; rows[y] += v / W;
      thumb[((y * 9 / H) | 0) * 12 + ((x * 12 / W) | 0)] += v;
    }
    for (let i = 0; i < thumb.length; i++) thumb[i] /= W * H / 108;
    let sat = 0;
    for (let i = 0; i < cb.length; i++) sat += Math.hypot(cb[i], cr[i]);
    return { Y, S, hp, cb, cr, hcb, hcr, thumb, rows, sat: sat / cb.length };
  }

  /* Grain is measured in a band slightly coarser than one pixel on purpose. Recorders save the same
   * analog picture at anything from 480 to 1080 lines, and that resizing wipes out the finest grain:
   * measuring there would score an upscaled recording far cleaner than a native one. */
  function grainBand(Y) {
    const t = new Float32Array(W * H), b = new Float32Array(W * H), o = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = y * W + x; t[p] = (Y[x ? p - 1 : p] + 2 * Y[p] + Y[x < W - 1 ? p + 1 : p]) / 4; }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = y * W + x; b[p] = (t[y ? p - W : p] + 2 * t[p] + t[y < H - 1 ? p + W : p]) / 4; }
    const V = 2 * W, g = 2.5 / 6; // 2.5 restores the level lost to the smoothing
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
      const p = y * W + x;
      o[p] = g * (4 * b[p] - 2 * (b[p - 2] + b[p + 2] + b[p - V] + b[p + V]) + b[p - V - 2] + b[p - V + 2] + b[p + V - 2] + b[p + V + 2]);
    }
    return o;
  }

  function highpass(a, w, h) {
    const o = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      o[p] = (4 * a[p] - 2 * (a[p - 1] + a[p + 1] + a[p - w] + a[p + w]) +
        a[p - w - 1] + a[p - w + 1] + a[p + w - 1] + a[p + w + 1]) / 6;
    }
    return o;
  }

  function isDuplicate(a, b) {
    let sum = 0, changed = 0, n = 0;
    for (let i = 0; i < a.Y.length; i += 3, n++) {
      const d = Math.abs(a.Y[i] - b.Y[i]); sum += d; if (d > 2.5) changed++;
    }
    return { dup: sum / n < 0.3 && changed / n < 0.003, mad: sum / n };
  }

  // ---- motion -------------------------------------------------------------
  function motion(cur, prev) {
    const mx = new Int16Array(MW * MH), my = new Int16Array(MW * MH), A = cur.S, B = prev.S;
    const R = 10;
    for (let by = 0; by < MH; by++) for (let bx = 0; bx < MW; bx++) {
      const x0 = bx * 8, y0 = by * 8;
      let best = Infinity, bdx = 0, bdy = 0;
      const tryAt = (dx, dy) => {
        if (x0 + dx < 0 || y0 + dy < 0 || x0 + dx + 8 > 160 || y0 + dy + 8 > 120) return;
        let s = (Math.abs(dx) + Math.abs(dy)) * 1.5; // prefer small motion on ties
        for (let y = 0; y < 8; y++) {
          let p = (y0 + y) * 160 + x0 + (y & 1), q = (y0 + y + dy) * 160 + x0 + dx + (y & 1);
          for (let x = 0; x < 4; x++, p += 2, q += 2) s += Math.abs(A[p] - B[q]);
          if (s >= best) return;
        }
        best = s; bdx = dx; bdy = dy;
      };
      tryAt(0, 0);
      const i = by * MW + bx;
      if (bx) tryAt(mx[i - 1] >> 1, my[i - 1] >> 1);
      if (by) tryAt(mx[i - MW] >> 1, my[i - MW] >> 1);
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) tryAt(dx, dy);
      // refine at 320x240
      const X = bx * 16, Yy = by * 16; let b2 = Infinity, fx = bdx * 2, fy = bdy * 2;
      for (let ey = -1; ey <= 1; ey++) for (let ex = -1; ex <= 1; ex++) {
        const dx = bdx * 2 + ex, dy = bdy * 2 + ey;
        if (X + dx < 0 || Yy + dy < 0 || X + dx + 16 > W || Yy + dy + 16 > H) continue;
        let s = 0;
        for (let y = 0; y < 16; y += 2) {
          const p = (Yy + y) * W + X, q = (Yy + y + dy) * W + X + dx;
          for (let x = 0; x < 16; x++) s += Math.abs(cur.Y[p + x] - prev.Y[q + x]);
        }
        if (s < b2) { b2 = s; fx = dx; fy = dy; }
      }
      mx[i] = fx; my[i] = fy;
    }
    return { mx, my };
  }

  // Correlation of the high-pass detail of a 16x16 cell with the previous frame, to half-pixel precision.
  function detailMatch(cur, prev, X, Yy, dx, dy) {
    const A = cur.hp, B = prev.hp;
    let best = -1, bestCov = 0, eB = 0;
    const at = (hx, hy) => {
      let saa = 0, sbb = 0, sab = 0;
      for (let y = 1; y < 15; y++) {
        const qy = Yy + y + dy; if (qy < 1 || qy + hy >= H - 1) continue;
        for (let x = 1; x < 15; x++) {
          const qx = X + x + dx; if (qx < 1 || qx + hx >= W - 1) continue;
          const a = A[(Yy + y) * W + X + x], q = qy * W + qx;
          const b = hx || hy ? (B[q] + B[q + hx] + B[q + hy * W] + B[q + hy * W + hx]) * 0.25 : B[q];
          saa += a * a; sbb += b * b; sab += a * b;
        }
      }
      const r = saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
      if (r > best) { best = r; bestCov = sab / 196; }
      return sbb / 196;
    };
    eB = at(0, 0);
    if (best < 0.85) for (let hy = -1; hy <= 1; hy++) for (let hx = -1; hx <= 1; hx++) if (hx || hy) at(hx, hy);
    // Below 0.25 the best of nine alignments is indistinguishable from chance.
    return best < 0.25 ? { r: 0, cov: 0, eB } : { r: clamp01(best), cov: Math.max(0, bestCov), eB };
  }

  // ---- damage detectors ---------------------------------------------------
  function snow(cur, prev, prev2, mv, out) {
    let mv2 = null, detail = 0;
    for (let by = 0; by < MH; by++) for (let bx = 0; bx < MW; bx++) {
      const i = by * MW + bx, X = bx * 16, Yy = by * 16, e = [0, 0, 0, 0];
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const v = cur.hp[(Yy + y) * W + X + x]; e[(y >> 3) * 2 + (x >> 3)] += v * v / 64;
      }
      const total = (e[0] + e[1] + e[2] + e[3]) / 4;
      let m = detailMatch(cur, prev, X, Yy, mv.mx[i], mv.my[i]);
      // Previous frame dirtier than this one: it cannot vouch for our detail, so ask the one before.
      if (prev2 && total > T.snowLo * T.snowLo && m.r < 0.7 && m.eB > 1.5 * total) {
        mv2 = mv2 || motion(cur, prev2);
        const n = detailMatch(cur, prev2, X, Yy, mv2.mx[i], mv2.my[i]);
        if (n.r > m.r) m = n;
      }
      detail += Math.sqrt(m.cov);
      for (let k = 0; k < 4; k++) {
        const sigma = Math.sqrt(e[k] * (1 - m.r));
        out[(by * 2 + (k >> 1)) * BW + bx * 2 + (k & 1)] = clamp01((sigma - T.snowLo) / (T.snowHi - T.snowLo));
      }
    }
    return detail / (MW * MH);
  }

  // Thin horizontal dashes that were not there a moment ago (impulse noise, sync hits).
  function streaks(cur, prev, mv, out) {
    const Y = cur.Y, P = prev.Y, L = T.streakLevel;
    const line = (A, x, y) => {
      if (y < 2 || y >= H - 2) return 0;
      const v = A[y * W + x], a = A[(y - 2) * W + x], b = A[(y + 2) * W + x];
      const hi = v - Math.max(a, b), lo = Math.min(a, b) - v;
      return hi > 0 ? hi : lo > 0 ? -lo : 0;
    };
    const count = new Uint16Array(NB);
    for (let y = 2; y < H - 2; y++) {
      let start = 0, sign = 0;
      for (let x = 0; x <= W; x++) {
        const v = x < W ? line(Y, x, y) : 0, s = v > L ? 1 : v < -L ? -1 : 0;
        if (s === sign) continue;
        if (sign && x - start >= T.streakRun) {
          let seen = 0, n = 0;
          for (let q = start; q < x; q += 2, n++) {
            const i = Math.min(MH - 1, y >> 4) * MW + (q >> 4), qx = q + mv.mx[i], qy = y + mv.my[i];
            if (qx < 0 || qx >= W) { seen++; continue; }
            for (let d = -2; d <= 2; d++) if (line(P, qx, qy + d) * sign > L * 0.4) { seen++; break; }
          }
          if (seen < n * 0.5) for (let q = start; q < x; q++) count[(y >> 3) * BW + (q >> 3)]++;
        }
        start = x; sign = s;
      }
    }
    for (let i = 0; i < NB; i++) out[i] = clamp01(count[i] / 20);
  }

  const median = a => { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; };

  // Lines knocked sideways: displaced relative to the frame's own motion AND visibly broken
  // from the line above/below. Needing both keeps parallax and roll from counting.
  function tearing(cur, prev, mv, out) {
    const R = 40, dy = median(mv.my), D = new Float32Array(H).fill(NaN), Y = cur.Y, P = prev.Y;
    const rowSad = (A, ya, B, yb, d) => {
      let s = 0, n = 0;
      for (let x = Math.max(0, -d) + 4; x < W - 4 - Math.max(0, d); x += 2, n++) s += Math.abs(A[ya * W + x] - B[yb * W + x + d]);
      return s / n;
    };
    const ys = [], ds = [];
    for (let y = 0; y < H; y++) {
      const q = y + dy; if (q < 0 || q >= H) continue;
      let best = Infinity, bd = 0, mean = 0;
      for (let d = -R; d <= R; d++) { const s = rowSad(Y, y, P, q, d); mean += s; if (s < best) { best = s; bd = d; } }
      mean /= 2 * R + 1;
      if (mean > 5 && best < mean * 0.7) { D[y] = bd; ys.push(y); ds.push(bd); }
    }
    if (ys.length < 40) return;
    // robust line fit: rolling the quad shears the picture linearly with y
    let a = median(ds), b = 0;
    for (let it = 0; it < 6; it++) {
      let sw = 0, sy = 0, sd = 0, syy = 0, syd = 0;
      for (let k = 0; k < ys.length; k++) {
        const y = ys[k] - H / 2, w = 1 / (1 + Math.pow((ds[k] - a - b * y) / 1.5, 2));
        sw += w; sy += w * y; sd += w * ds[k]; syy += w * y * y; syd += w * y * ds[k];
      }
      const den = sw * syy - sy * sy; if (den < 1e-6) break;
      b = (sw * syd - sy * sd) / den; a = (sd - b * sy) / sw;
    }
    const dev = new Float32Array(H);
    for (let y = 0; y < H; y++) dev[y] = isNaN(D[y]) ? 0 : D[y] - a - b * (y - H / 2);
    const broken = (y, jump) => { // between rows y-1 and y
      if (y < 1 || y >= H || Math.abs(jump) < 1) return false;
      const j = Math.round(jump);
      for (const [p, q] of [[y, y - 1], [y + 1, y - 1], [y, y - 2]]) { // the line on the seam may be a blend of both sides
        if (q < 0 || p >= H) continue;
        const zero = rowSad(Y, p, Y, q, 0); let best = Infinity;
        for (let d = j - 1; d <= j + 1; d++) best = Math.min(best, rowSad(Y, p, Y, q, d));
        if (zero > 3 && zero > best * 1.25) return true;
      }
      return false;
    };
    const rowDamage = new Float32Array(H);
    for (let y = 0; y < H;) {
      if (Math.abs(dev[y]) < T.tearLo) { y++; continue; }
      let e = y + 1; while (e < H && Math.abs(dev[e]) >= T.tearLo && Math.abs(dev[e] - dev[e - 1]) < 2) e++;
      const top = y > 0 ? dev[y] - dev[y - 1] : 0, bot = e < H ? dev[e] - dev[e - 1] : 0;
      if (broken(y, top) || broken(e, bot))
        for (let r = y; r < e; r++) rowDamage[r] = clamp01((Math.abs(dev[r]) - T.tearLo) / (T.tearHi - T.tearLo));
      y = e;
    }
    for (let by = 0; by < BH; by++) {
      let s = 0; for (let k = 0; k < 8; k++) s += rowDamage[by * 8 + k] / 8;
      for (let bx = 0; bx < BW; bx++) out[by * BW + bx] = s;
    }
  }

  // Full-width bands that suddenly turn darker or brighter.
  function bars(cur, prev, prev2, mv, out) {
    const jump = (old, v, by) => {
      const dx = median(v.mx), dy = median(v.my), qy = by * 8 + dy; let up = 0, down = 0, sum = 0, n = 0; if (qy < 0 || qy + 8 > H) return 0;
      for (let bx = 0; bx < MW; bx++) {
        const px = bx * 16, qx = px + dx; if (qx < 0 || qx + 16 > W) continue; let d = 0;
        for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) d += (cur.Y[(by * 8 + y) * W + px + x] - old.Y[(qy + y) * W + qx + x]) / 128;
        n++; sum += Math.abs(d); if (d > T.barLo) up++; if (d < -T.barLo) down++;
      }
      return n >= 10 && Math.max(up, down) >= n * 0.85 ? sum / n : 0;
    };
    let mv2 = null;
    for (let by = 0; by < BH; by++) {
      let j = jump(prev, mv, by); if (j > 0 && prev2) { mv2 = mv2 || motion(cur, prev2); j = Math.min(j, jump(prev2, mv2, by)); }
      const d = clamp01((j - T.barLo) / (T.barHi - T.barLo)); for (let bx = 0; bx < BW; bx++) out[by * BW + bx] = Math.max(out[by * BW + bx], d);
    }
  }

  function chroma(cur, prev, mv, out) {
    for (let by = 0; by < MH; by++) for (let bx = 0; bx < MW; bx++) {
      const i = by * MW + bx, dx = Math.round(mv.mx[i] / 4), dy = Math.round(mv.my[i] / 4);
      let v = 0;
      for (const [A, B] of [[cur.hcb, prev.hcb], [cur.hcr, prev.hcr]]) {
        let aa = 0, ab = 0, bb = 0;
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
          const qx = Math.min(CW - 1, Math.max(0, bx * 4 + x + dx)), qy = Math.min(CH - 1, Math.max(0, by * 4 + y + dy));
          const a = A[(by * 4 + y) * CW + bx * 4 + x], b = B[qy * CW + qx];
          aa += a * a; ab += a * b; bb += b * b;
        }
        v += aa / 16 * (1 - clamp01(ab / Math.sqrt(aa * bb + 1e-6)));
      }
      const d = T.chromaWeight * clamp01((Math.sqrt(v) - T.chromaLo) / (T.chromaHi - T.chromaLo));
      out[by * 2 * BW + bx * 2] = out[by * 2 * BW + bx * 2 + 1] = out[(by * 2 + 1) * BW + bx * 2] = out[(by * 2 + 1) * BW + bx * 2 + 1] = d;
    }
  }

  // Vertical hold lost: the picture wraps around vertically.
  function rolled(cur, prev) {
    const a = cur.rows, b = prev.rows; let ma = 0, mb = 0;
    for (let i = 0; i < H; i++) { ma += a[i] / H; mb += b[i] / H; }
    let va = 0, vb = 0;
    for (let i = 0; i < H; i++) { va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; }
    if (va / H < 30 || vb / H < 30) return false;
    const c = s => { let r = 0; for (let i = 0; i < H; i++) r += (a[i] - ma) * (b[(i + s + H) % H] - mb); return r / Math.sqrt(va * vb); };
    let near = -1, far = -1;
    for (let s = -H / 2; s < H / 2; s += 2) { const r = c(s); if (Math.abs(s) <= 32) near = Math.max(near, r); else far = Math.max(far, r); }
    return far > 0.9 && far - near > 0.25;
  }

  // Blue/black "no signal" screens. Real analog pictures are never this flat, OSD text is tolerated.
  function isBlank(f) {
    const means = [], sds = [];
    for (let by = 0; by < BH; by++) for (let bx = 0; bx < BW; bx++) {
      let s = 0, q = 0;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const v = f.Y[(by * 8 + y) * W + bx * 8 + x]; s += v; q += v * v; }
      s /= 64; means.push(s); sds.push(Math.sqrt(Math.max(0, q / 64 - s * s)));
    }
    means.sort((a, b) => a - b); sds.sort((a, b) => a - b);
    return sds[NB * 0.75 | 0] < 1.2 && means[NB * 0.88 | 0] - means[NB * 0.12 | 0] < 5;
  }

  function compare(cur, prev, prev2) {
    const layers = [0, 1, 2, 3].map(() => new Float32Array(NB)), map = new Uint8Array(NB);
    const blank = isBlank(cur);
    const res = { parts: [0, 0, 0, 0, 0], damage: 0, detail: 0, sat: cur.sat, blank, map };
    if (blank) { res.damage = 1; res.parts[4] = 1; map.fill(255); return res; }
    if (!prev) return null;
    const mv = motion(cur, prev);
    res.detail = snow(cur, prev, prev2, mv, layers[0]);
    streaks(cur, prev, mv, layers[1]);
    tearing(cur, prev, mv, layers[2]);
    bars(cur, prev, prev2, mv, layers[2]);
    chroma(cur, prev, mv, layers[3]);
    const roll = rolled(cur, prev) ? T.rollDamage : 0;
    for (let i = 0; i < NB; i++) {
      const v = [layers[0][i], layers[1][i], Math.max(roll, layers[2][i]), layers[3][i]];
      const d = 1 - (1 - v[0]) * (1 - v[1]) * (1 - v[2]) * (1 - v[3]), s = v[0] + v[1] + v[2] + v[3];
      map[i] = Math.round(d * 255); res.damage += d / NB;
      if (s) for (let k = 0; k < 4; k++) res.parts[k] += d * v[k] / s / NB;
    }
    return res;
  }

  /* Streaming wrapper: push frames in order, get one record per frame.
   * Duplicate frames (30 fps content in a 60 fps recording) inherit the score of their original,
   * and never serve as a motion reference: a copy would "vouch" for its own static. */
  function createStream() {
    let last = null, before = null, lastRec = null, first = null, dupSince = null;
    const recs = [];
    return {
      recs,
      push(f, t) {
        const base = { t, thumb: f.thumb, dup: false, frozen: 0, mad: 0 };
        let rec;
        if (last) {
          const d = isDuplicate(f, last); base.mad = d.mad;
          if (d.dup) {
            if (dupSince === null) dupSince = lastRec.t;
            rec = { ...lastRec, ...base, dup: true, frozen: t - dupSince };
            recs.push(rec); return rec;
          }
        }
        dupSince = null;
        const r = compare(f, last, before);
        rec = { ...base, ...(r || { parts: [0, 0, 0, 0, 0], damage: 0, detail: 0, sat: f.sat, blank: false, map: new Uint8Array(NB) }) };
        if (!r) first = rec;
        else if (first) { // the opening frame has nothing to compare with: borrow its neighbour's result
          for (const q of recs) if (!q.blank) Object.assign(q, { parts: rec.parts, damage: rec.damage, detail: rec.detail, map: rec.map });
          first = null;
        }
        recs.push(rec); before = last; last = f; lastRec = rec; return rec;
      },
      // A gap in sampling: frames either side are not neighbours.
      breakReference() { before = null; },
    };
  }

  /* Second pass over a whole source: judgements that need context. */
  function finalize(recs, opts = {}) {
    const n = recs.length, sats = recs.filter(r => !r.blank).map(r => r.sat).sort((a, b) => a - b);
    const normalSat = sats.length ? sats[sats.length * 0.75 | 0] : 0;
    // was the picture moving before it froze?
    const out = new Array(n);
    let lively = 0, liveAtFreeze = false, frozenRun = null;
    for (let i = 0; i < n; i++) {
      const r = recs[i];
      if (!r.dup) { lively = lively * 0.8 + r.mad * 0.2; frozenRun = null; }
      else if (frozenRun === null) { frozenRun = i; liveAtFreeze = lively > 2; }
      const o = { t: r.t, score: 0, parts: r.parts.slice(), detail: r.detail, blank: r.blank, frozen: false, noColour: false, dup: r.dup };
      let d = r.damage;
      if (!r.blank && normalSat > 6 && r.sat < normalSat * 0.2) {
        o.noColour = true; const nd = 1 - (1 - d) * (1 - T.colourLossWeight); o.parts[3] += nd - d; d = nd;
      }
      o.score = 100 * (1 - d); out[i] = o;
    }
    if (opts.freezeIsLoss !== false) {
      lively = 0; let i = 0;
      while (i < n) {
        if (!recs[i].dup) { lively = lively * 0.8 + recs[i].mad * 0.2; i++; continue; }
        let e = i; while (e < n && recs[e].dup) e++;
        if (lively > 2 && recs[e - 1].frozen > T.freezeSeconds)
          for (let k = i; k < e; k++) { out[k].frozen = true; out[k].score = 0; out[k].parts = [0, 0, 0, 0, 1]; }
        i = e;
      }
    }
    return out;
  }

  // ---- letterbox / pillarbox detection ------------------------------------
  // samples: array of Float32 luma images w*h. Bars are dark in every sample.
  function activeArea(samples, w, h) {
    const max = new Float32Array(w * h);
    for (const s of samples) for (let i = 0; i < max.length; i++) if (s[i] > max[i]) max[i] = s[i];
    const lit = (n, get) => { let c = 0; for (let i = 0; i < n; i++) if (get(i) > 34) c++; return c > n * 0.12; };
    const col = x => lit(h, y => max[y * w + x]), row = y => lit(w, x => max[y * w + x]);
    let l = 0, r = w - 1, t = 0, b = h - 1;
    while (l < r && !col(l)) l++; while (r > l && !col(r)) r--;
    while (t < b && !row(t)) t++; while (b > t && !row(b)) b--;
    if (r - l < w * 0.4 || b - t < h * 0.4) return { x: 0, y: 0, w: 1, h: 1 };
    const c = { x: l / w, y: t / h, w: (r - l + 1) / w, h: (b - t + 1) / h };
    if (c.w > 0.985) { c.x = 0; c.w = 1; } if (c.h > 0.985) { c.y = 0; c.h = 1; }
    return c;
  }

  return { W, H, BW, BH, T, TYPES, prepare, compare, createStream, finalize, activeArea };
}
if (typeof module !== 'undefined') module.exports = AnalyzerFactory;
