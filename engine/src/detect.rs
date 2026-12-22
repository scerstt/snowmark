//! Damage detectors: each compares a frame with its motion-compensated predecessor.

use crate::simd::{corr, sad};
use crate::*;

pub struct Motion {
    pub x: [i32; MW * MH],
    pub y: [i32; MW * MH],
}

pub fn motion(cur: &Frame, prev: &Frame) -> Motion {
    const R: i32 = 10;
    let mut mv = Motion { x: [0; MW * MH], y: [0; MW * MH] };
    for by in 0..MH {
        for bx in 0..MW {
            let (x0, y0) = (bx as i32 * 8, by as i32 * 8);
            let mut best = (f32::INFINITY, 0i32, 0i32);
            let mut try_at = |dx: i32, dy: i32| {
                if x0 + dx < 0 || y0 + dy < 0 || x0 + dx + 8 > 160 || y0 + dy + 8 > 120 {
                    return;
                }
                let mut s = (dx.abs() + dy.abs()) as f32 * 1.5; // prefer small motion on ties
                for y in 0..8usize {
                    // every other pixel, checkerboarded; the split planes make those four values contiguous
                    let odd = y & 1;
                    let q = (x0 + dx) as usize + odd;
                    let a = &cur.half[odd][(y0 as usize + y) * 80 + x0 as usize / 2..][..4];
                    let b = &prev.half[q & 1][((y0 + dy) as usize + y) * 80 + q / 2..][..4];
                    s += sad(a, b);
                    if s >= best.0 {
                        return;
                    }
                }
                best = (s, dx, dy);
            };
            try_at(0, 0);
            let i = by * MW + bx;
            if bx > 0 {
                try_at(mv.x[i - 1] >> 1, mv.y[i - 1] >> 1);
            }
            if by > 0 {
                try_at(mv.x[i - MW] >> 1, mv.y[i - MW] >> 1);
            }
            for dy in -R..=R {
                for dx in -R..=R {
                    try_at(dx, dy);
                }
            }
            // refine at full size
            let (px, py) = (bx as i32 * 16, by as i32 * 16);
            let mut fine = (f32::INFINITY, best.1 * 2, best.2 * 2);
            for ey in -1..=1 {
                for ex in -1..=1 {
                    let (dx, dy) = (best.1 * 2 + ex, best.2 * 2 + ey);
                    if px + dx < 0 || py + dy < 0 || px + dx + 16 > W as i32 || py + dy + 16 > H as i32 {
                        continue;
                    }
                    let s: f32 = (0..16)
                        .step_by(2)
                        .map(|y| sad(&cur.y[((py + y) * W as i32 + px) as usize..][..16], &prev.y[((py + y + dy) * W as i32 + px + dx) as usize..][..16]))
                        .sum();
                    if s < fine.0 {
                        fine = (s, dx, dy);
                    }
                }
            }
            mv.x[i] = fine.1;
            mv.y[i] = fine.2;
        }
    }
    mv
}

struct Match {
    r: f32,
    cov: f32,
    energy: f32,
}

/// Correlation of a 16x16 cell's fine detail with the previous frame, to half-pixel precision.
fn detail_match(cur: &Frame, prev: &Frame, px: usize, py: usize, dx: i32, dy: i32) -> Match {
    let (w, h) = (W as i32, H as i32);
    let base = px as i32 + dx;
    let at = |hx: i32, hy: i32| -> Match {
        let mut acc = [0f32; 3];
        // columns 1..15 of the cell whose source stays inside the picture
        let (x0, x1) = (1.max(1 - base), 15.min(w - 1 - hx - base));
        if x1 > x0 {
            let n = (x1 - x0) as usize;
            for y in 1..15 {
                let qy = py as i32 + y + dy;
                if qy < 1 || qy + hy >= h - 1 {
                    continue;
                }
                let a = &cur.grain[(py + y as usize) * W + px + x0 as usize..][..n];
                let b = |o: i32| &prev.grain[(qy * w + base + x0 + o) as usize..][..n];
                if hx == 0 && hy == 0 {
                    corr(a, b(0), &mut acc);
                } else {
                    let (b0, b1, b2, b3) = (b(0), b(hx), b(hy * w), b(hy * w + hx));
                    let mut avg = [0f32; 14];
                    for k in 0..n {
                        avg[k] = (b0[k] + b1[k] + b2[k] + b3[k]) * 0.25;
                    }
                    corr(a, &avg[..n], &mut acc);
                }
            }
        }
        let [aa, bb, ab] = acc;
        Match { r: if aa > 0.0 && bb > 0.0 { ab / (aa * bb).sqrt() } else { 0.0 }, cov: ab / 196.0, energy: bb / 196.0 }
    };
    let mut best = at(0, 0);
    let energy = best.energy;
    if best.r < 0.85 {
        for (hx, hy) in [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)] {
            let m = at(hx, hy);
            if m.r > best.r {
                best = m;
            }
        }
    }
    // Below 0.25 the best of nine alignments is indistinguishable from chance.
    if best.r < 0.25 {
        Match { r: 0.0, cov: 0.0, energy }
    } else {
        Match { r: best.r.min(1.0), cov: best.cov.max(0.0), energy }
    }
}

/// Level of fine grain the previous frame cannot account for, in grey levels per block.
/// Returns the average level of persistent detail.
pub fn snow(cur: &Frame, prev: &Frame, prev2: Option<&Frame>, mv: &Motion, out: &mut [f32; NB]) -> f32 {
    let mut mv2: Option<Motion> = None;
    let mut detail = 0f32;
    for by in 0..MH {
        for bx in 0..MW {
            let (i, px, py) = (by * MW + bx, bx * 16, by * 16);
            let mut e = [0f32; 4];
            for y in 0..16 {
                let r = &cur.grain[(py + y) * W + px..][..16];
                for (x, v) in r.iter().enumerate() {
                    e[(y >> 3) * 2 + (x >> 3)] += v * v / 64.0;
                }
            }
            let total = e.iter().sum::<f32>() / 4.0;
            let mut m = detail_match(cur, prev, px, py, mv.x[i], mv.y[i]);
            // Previous frame dirtier than this one: it cannot vouch for our detail, so ask the one before.
            if let Some(p2) = prev2 {
                if total > tune::SNOW.0 * tune::SNOW.0 && m.r < 0.7 && m.energy > 1.5 * total {
                    let v = mv2.get_or_insert_with(|| motion(cur, p2));
                    let n = detail_match(cur, p2, px, py, v.x[i], v.y[i]);
                    if n.r > m.r {
                        m = n;
                    }
                }
            }
            detail += m.cov.sqrt();
            for (k, e) in e.iter().enumerate() {
                out[(by * 2 + (k >> 1)) * BW + bx * 2 + (k & 1)] = (e * (1.0 - m.r)).sqrt();
            }
        }
    }
    detail / (MW * MH) as f32
}

/// Thin horizontal dashes that were not there a moment ago (impulse noise, sync hits).
pub fn streaks(cur: &Frame, prev: &Frame, mv: &Motion, out: &mut [f32; NB]) {
    let level = tune::STREAK_LEVEL;
    let mut count = [0u16; NB];
    for y in 2..H - 2 {
        let line = &cur.line[y * W..][..W];
        let (mut start, mut sign) = (0usize, 0i32);
        for x in 0..=W {
            let v = if x < W { line[x] } else { 0.0 };
            let s = (v > level) as i32 - (v < -level) as i32;
            if s == sign {
                continue;
            }
            if sign != 0 && x - start >= tune::STREAK_RUN {
                let (mut seen, mut n) = (0, 0);
                for q in (start..x).step_by(2) {
                    n += 1;
                    let i = (y >> 4).min(MH - 1) * MW + (q >> 4);
                    let (qx, qy) = (q as i32 + mv.x[i], y as i32 + mv.y[i]);
                    let known = qx < 0
                        || qx >= W as i32
                        || (-2..=2).any(|d| (0..H as i32).contains(&(qy + d)) && prev.line[((qy + d) * W as i32 + qx) as usize] * sign as f32 > level * 0.4);
                    seen += known as i32;
                }
                if (seen as f32) < n as f32 * 0.5 {
                    for q in start..x {
                        count[(y >> 3) * BW + (q >> 3)] += 1;
                    }
                }
            }
            start = x;
            sign = s;
        }
    }
    for (o, c) in out.iter_mut().zip(count) {
        *o = (c as f32 / 20.0).min(1.0);
    }
}

fn median(v: &[i32]) -> i32 {
    let mut v = v.to_vec();
    v.sort_unstable();
    v[v.len() / 2]
}

/// Mean difference between two lines, the second shifted by `d`, on every other pixel.
fn row_sad(a: &Frame, ya: usize, b: &Frame, yb: usize, d: i32) -> f32 {
    let from = (-d).max(0) + 4;
    let to = W as i32 - 4 - d.max(0);
    let n = ((to - from + 1) / 2) as usize;
    let (pa, pb) = (from as usize, (from + d) as usize);
    let ra = &a.y_split[pa & 1][ya * W / 2 + pa / 2..][..n];
    let rb = &b.y_split[pb & 1][yb * W / 2 + pb / 2..][..n];
    sad(ra, rb) / n as f32
}

/// Lines knocked sideways: displaced relative to the frame's own motion AND visibly broken from
/// the line above or below. Needing both keeps parallax and roll from counting.
pub fn tearing(cur: &Frame, prev: &Frame, mv: &Motion, out: &mut [f32; BH]) {
    const R: i32 = 40;
    let dy = median(&mv.y);
    let mut shift = [None::<f64>; H];
    let mut pts: Vec<(f64, f64)> = Vec::with_capacity(H);
    for (y, slot) in shift.iter_mut().enumerate() {
        let q = y as i32 + dy;
        if q < 0 || q >= H as i32 {
            continue;
        }
        let (mut best, mut at, mut mean) = (f32::INFINITY, 0, 0f32);
        for d in -R..=R {
            let s = row_sad(cur, y, prev, q as usize, d);
            mean += s;
            if s < best {
                best = s;
                at = d;
            }
        }
        mean /= (2 * R + 1) as f32;
        if mean > 5.0 && best < mean * 0.7 {
            *slot = Some(at as f64);
            pts.push((y as f64 - H as f64 / 2.0, at as f64));
        }
    }
    if pts.len() < 40 {
        return;
    }
    // robust line fit: rolling the quad shears the picture linearly with y
    let mut a = median(&pts.iter().map(|p| p.1 as i32).collect::<Vec<_>>()) as f64;
    let mut b = 0f64;
    for _ in 0..6 {
        let (mut sw, mut sy, mut sd, mut syy, mut syd) = (0f64, 0f64, 0f64, 0f64, 0f64);
        for &(y, d) in &pts {
            let w = 1.0 / (1.0 + ((d - a - b * y) / 1.5).powi(2));
            sw += w;
            sy += w * y;
            sd += w * d;
            syy += w * y * y;
            syd += w * y * d;
        }
        let den = sw * syy - sy * sy;
        if den < 1e-6 {
            break;
        }
        b = (sw * syd - sy * sd) / den;
        a = (sd - b * sy) / sw;
    }
    let mut dev = [0f32; H];
    for (y, v) in dev.iter_mut().enumerate() {
        if let Some(d) = shift[y] {
            *v = (d - a - b * (y as f64 - H as f64 / 2.0)) as f32;
        }
    }
    // is there a sideways break between lines y-1 and y?
    let broken = |y: usize, jump: f32| {
        if y < 1 || y >= H || jump.abs() < 1.0 {
            return false;
        }
        let j = (jump + 0.5).floor() as i32;
        // the line on the seam may be a blend of both sides
        [(y as i32, y as i32 - 1), (y as i32 + 1, y as i32 - 1), (y as i32, y as i32 - 2)].iter().any(|&(p, q)| {
            if q < 0 || p >= H as i32 {
                return false;
            }
            let at = |d| row_sad(cur, p as usize, cur, q as usize, d);
            let zero = at(0);
            let best = (j - 1..=j + 1).map(at).fold(f32::INFINITY, |m, v| if v < m { v } else { m });
            zero > 3.0 && zero > best * 1.25
        })
    };
    let lo = tune::TEAR.0;
    let mut damage = [0f32; H];
    let mut y = 0;
    while y < H {
        if dev[y].abs() < lo {
            y += 1;
            continue;
        }
        let mut e = y + 1;
        while e < H && dev[e].abs() >= lo && (dev[e] - dev[e - 1]).abs() < 2.0 {
            e += 1;
        }
        let top = if y > 0 { dev[y] - dev[y - 1] } else { 0.0 };
        let bottom = if e < H { dev[e] - dev[e - 1] } else { 0.0 };
        if broken(y, top) || broken(e, bottom) {
            for r in y..e {
                damage[r] = ramp(dev[r].abs(), tune::TEAR);
            }
        }
        y = e;
    }
    for (rows, o) in damage.chunks_exact(8).zip(out) {
        *o = rows.iter().sum::<f32>() / 8.0;
    }
}

pub fn chroma(cur: &Frame, prev: &Frame, mv: &Motion, out: &mut [f32; MW * MH]) {
    let quarter = |v: i32| (v as f32 / 4.0 + 0.5).floor() as i32;
    for by in 0..MH {
        for bx in 0..MW {
            let i = by * MW + bx;
            let (dx, dy) = (quarter(mv.x[i]), quarter(mv.y[i]));
            let mut v = 0f32;
            for (a, b) in [(&cur.hcb, &prev.hcb), (&cur.hcr, &prev.hcr)] {
                let (mut aa, mut ab, mut bb) = (0f32, 0f32, 0f32);
                for y in 0..4 {
                    for x in 0..4 {
                        let qx = ((bx * 4 + x) as i32 + dx).clamp(0, CW as i32 - 1) as usize;
                        let qy = ((by * 4 + y) as i32 + dy).clamp(0, CH as i32 - 1) as usize;
                        let (p, q) = (a[(by * 4 + y) * CW + bx * 4 + x], b[qy * CW + qx]);
                        aa += p * p;
                        ab += p * q;
                        bb += q * q;
                    }
                }
                v += aa / 16.0 * (1.0 - (ab / (aa * bb + 1e-6).sqrt()).clamp(0.0, 1.0));
            }
            out[i] = tune::CHROMA_WEIGHT * ramp(v.sqrt(), tune::CHROMA);
        }
    }
}

/// Bars and flashes: full-width bands that suddenly turn darker or brighter. Scenery never changes
/// brightness by the same sign right across the picture at once, once the camera's motion is removed.
pub fn bars(cur: &Frame, prev: &Frame, prev2: Option<&Frame>, mv: &Motion, out: &mut [f32; BH]) {
    let jump = |old: &Frame, mv: &Motion, by: usize| -> f32 {
        let (dx, dy) = (median(&mv.x), median(&mv.y));
        let (mut up, mut down, mut sum, mut n) = (0, 0, 0f32, 0);
        let qy = by as i32 * 8 + dy;
        if qy < 0 || qy + 8 > H as i32 {
            return 0.0;
        }
        for bx in 0..MW {
            let (px, qx) = (bx * 16, bx as i32 * 16 + dx);
            if qx < 0 || qx + 16 > W as i32 {
                continue;
            }
            let mut d = 0f32;
            for y in 0..8 {
                let a = &cur.y[(by * 8 + y) * W + px..][..16];
                let b = &old.y[(qy as usize + y) * W + qx as usize..][..16];
                d += a.iter().sum::<f32>() - b.iter().sum::<f32>();
            }
            d /= 128.0;
            n += 1;
            sum += d.abs();
            up += (d > tune::BAR.0) as i32;
            down += (d < -tune::BAR.0) as i32;
        }
        if n >= 10 && up.max(down) as f32 >= n as f32 * 0.85 { sum / n as f32 } else { 0.0 }
    };
    let mut mv2: Option<Motion> = None;
    for (by, o) in out.iter_mut().enumerate() {
        let mut j = jump(prev, mv, by);
        // If the frame before last agrees with this one, the bar was in the previous frame, not here.
        if let (true, Some(p2)) = (j > 0.0, prev2) {
            let v = mv2.get_or_insert_with(|| motion(cur, p2));
            j = j.min(jump(p2, v, by));
        }
        *o = ramp(j, tune::BAR);
    }
}

/// Vertical hold lost: the picture wraps around vertically.
pub fn rolled(cur: &Frame, prev: &Frame) -> bool {
    let centre = |r: &[f32; H]| {
        let m = r.iter().sum::<f32>() / H as f32;
        r.map(|v| v - m)
    };
    let (a, b) = (centre(&cur.rows), centre(&prev.rows));
    let power = |r: &[f32; H]| r.iter().map(|v| v * v).sum::<f32>();
    let (va, vb) = (power(&a), power(&b));
    if va / (H as f32) < 30.0 || vb / (H as f32) < 30.0 {
        return false;
    }
    let (mut near, mut far) = (-1f32, -1f32);
    for s in (-(H as i32) / 2..H as i32 / 2).step_by(2) {
        let k = s.rem_euclid(H as i32) as usize;
        let mut acc = [0f32; 3];
        corr(&a[..H - k], &b[k..], &mut acc);
        corr(&a[H - k..], &b[..k], &mut acc);
        let r = acc[2] / (va * vb).sqrt();
        if s.abs() <= 32 {
            near = near.max(r)
        } else {
            far = far.max(r)
        }
    }
    far > 0.9 && far - near > 0.25
}
