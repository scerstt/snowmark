//! Per-frame features, computed once and reused when the next frame arrives.

use crate::*;

pub struct Frame {
    /// Luma, 320x240.
    pub y: Vec<f32>,
    /// Luma with even and odd columns separated, so every-other-pixel comparisons are contiguous.
    pub y_split: [Vec<f32>; 2],
    /// Half-size luma, 160x120, split the same way.
    pub half: [Vec<f32>; 2],
    /// Grain band.
    pub grain: Vec<f32>,
    /// Signed strength of thin horizontal lines.
    pub line: Vec<f32>,
    pub hcb: Vec<f32>,
    pub hcr: Vec<f32>,
    pub thumb: [f32; THUMB],
    pub rows: [f32; H],
    pub sat: f32,
}

impl Frame {
    /// `rgba` holds 320x240 (`scale` 1) or 640x480 (`scale` 2) pixels.
    pub fn new(rgba: &[u8], scale: usize) -> Frame {
        assert!(scale == 1 || scale == 2);
        let stride = W * scale * 4;
        assert!(rgba.len() >= stride * H * scale);
        let mut y = vec![0f32; W * H];
        let (mut cb, mut cr) = (vec![0f32; CW * CH], vec![0f32; CW * CH]);
        let inv = 1.0 / (scale * scale) as f32;
        for (yy, out) in y.chunks_exact_mut(W).enumerate() {
            let top = &rgba[yy * scale * stride..][..stride];
            let bottom = &rgba[(yy * scale + scale - 1) * stride..][..stride];
            for (x, o) in out.iter_mut().enumerate() {
                let mut px = [0f32; 3];
                for (k, v) in px.iter_mut().enumerate() {
                    *v = if scale == 1 {
                        top[x * 4 + k] as f32
                    } else {
                        let p = x * 8 + k;
                        (top[p] as u32 + top[p + 4] as u32 + bottom[p] as u32 + bottom[p + 4] as u32) as f32 * inv
                    };
                }
                let l = 0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2];
                *o = l;
                let c = (yy >> 2) * CW + (x >> 2);
                cb[c] += (px[2] - l) * (0.564 / 16.0);
                cr[c] += (px[0] - l) * (0.713 / 16.0);
            }
        }

        let mut y_split = [vec![0f32; W * H / 2], vec![0f32; W * H / 2]];
        for (i, p) in y.chunks_exact(2).enumerate() {
            y_split[0][i] = p[0];
            y_split[1][i] = p[1];
        }
        let mut half = [vec![0f32; 80 * 120], vec![0f32; 80 * 120]];
        for yy in 0..120 {
            for x in 0..160 {
                let p = yy * 2 * W + x * 2;
                half[x & 1][yy * 80 + (x >> 1)] = (y[p] + y[p + 1] + y[p + W] + y[p + W + 1]) * 0.25;
            }
        }
        let (mut thumb, mut rows) = ([0f32; THUMB], [0f32; H]);
        for (yy, row) in y.chunks_exact(W).enumerate() {
            rows[yy] = row.iter().sum::<f32>() / W as f32;
            for (x, v) in row.iter().enumerate() {
                thumb[(yy * 9 / H) * 12 + x * 12 / W] += v;
            }
        }
        thumb.iter_mut().for_each(|v| *v /= (W * H) as f32 / THUMB as f32);
        let sat = cb.iter().zip(&cr).map(|(a, b)| (a * a + b * b).sqrt()).sum::<f32>() / (CW * CH) as f32;
        Frame { grain: grain_band(&y), line: thin_lines(&y), hcb: highpass(&cb), hcr: highpass(&cr), y, y_split, half, thumb, rows, sat }
    }

    /// Share of change against another frame: (is a copy, mean absolute difference).
    pub fn same_as(&self, other: &Frame) -> (bool, f32) {
        let (mut sum, mut changed, mut n) = (0f32, 0u32, 0u32);
        for (a, b) in self.y.iter().zip(&other.y).step_by(3) {
            let d = (a - b).abs();
            sum += d;
            changed += (d > 2.5) as u32;
            n += 1;
        }
        let (mad, changed) = (sum / n as f32, changed as f32 / n as f32);
        (mad < 0.3 && changed < 0.003, mad)
    }

    /// Blue/black "no signal" screens. Real analog pictures are never this flat; OSD text is tolerated.
    pub fn is_blank(&self) -> bool {
        let (mut means, mut sds) = (Vec::with_capacity(NB), Vec::with_capacity(NB));
        for by in 0..BH {
            for bx in 0..BW {
                let (mut s, mut q) = (0f32, 0f32);
                for y in 0..8 {
                    for v in &self.y[(by * 8 + y) * W + bx * 8..][..8] {
                        s += v;
                        q += v * v;
                    }
                }
                s /= 64.0;
                means.push(s);
                sds.push((q / 64.0 - s * s).max(0.0).sqrt());
            }
        }
        means.sort_unstable_by(f32::total_cmp);
        sds.sort_unstable_by(f32::total_cmp);
        sds[NB * 3 / 4] < 1.2 && means[NB * 88 / 100] - means[NB * 12 / 100] < 5.0
    }
}

/// Grain is measured in a band slightly coarser than one pixel on purpose. Recorders save the same
/// analog picture at anything from 480 to 1080 lines, and that resizing wipes out the finest grain:
/// measuring there would score an upscaled recording far cleaner than a native one.
fn grain_band(y: &[f32]) -> Vec<f32> {
    let (mut t, mut b, mut o) = (vec![0f32; W * H], vec![0f32; W * H], vec![0f32; W * H]);
    for (src, dst) in y.chunks_exact(W).zip(t.chunks_exact_mut(W)) {
        for x in 1..W - 1 {
            dst[x] = (src[x - 1] + 2.0 * src[x] + src[x + 1]) * 0.25;
        }
        dst[0] = (3.0 * src[0] + src[1]) * 0.25;
        dst[W - 1] = (src[W - 2] + 3.0 * src[W - 1]) * 0.25;
    }
    for (yy, dst) in b.chunks_exact_mut(W).enumerate() {
        let (u, c, d) = (row(&t, yy.saturating_sub(1)), row(&t, yy), row(&t, (yy + 1).min(H - 1)));
        for x in 0..W {
            dst[x] = (u[x] + 2.0 * c[x] + d[x]) * 0.25;
        }
    }
    const G: f32 = 2.5 / 6.0; // 2.5 restores the level lost to the smoothing
    for yy in 2..H - 2 {
        let (u, c, d) = (row(&b, yy - 2), row(&b, yy), row(&b, yy + 2));
        let dst = &mut o[yy * W..][..W];
        for x in 2..W - 2 {
            dst[x] = G * (4.0 * c[x] - 2.0 * (c[x - 2] + c[x + 2] + u[x] + d[x]) + u[x - 2] + u[x + 2] + d[x - 2] + d[x + 2]);
        }
    }
    o
}

fn row(a: &[f32], y: usize) -> &[f32] {
    &a[y * W..][..W]
}

/// How far each pixel stands out from the lines two above and two below, positive for bright lines.
fn thin_lines(y: &[f32]) -> Vec<f32> {
    let mut o = vec![0f32; W * H];
    for yy in 2..H - 2 {
        let (u, c, d) = (row(y, yy - 2), row(y, yy), row(y, yy + 2));
        let dst = &mut o[yy * W..][..W];
        for x in 0..W {
            let (lo, hi) = if u[x] < d[x] { (u[x], d[x]) } else { (d[x], u[x]) };
            let (above, below) = (c[x] - hi, lo - c[x]);
            dst[x] = if above > 0.0 { above } else if below > 0.0 { -below } else { 0.0 };
        }
    }
    o
}

fn highpass(a: &[f32]) -> Vec<f32> {
    let mut o = vec![0f32; CW * CH];
    for y in 1..CH - 1 {
        for x in 1..CW - 1 {
            let p = y * CW + x;
            o[p] = (4.0 * a[p] - 2.0 * (a[p - 1] + a[p + 1] + a[p - CW] + a[p + CW]) + a[p - CW - 1] + a[p - CW + 1] + a[p + CW - 1] + a[p + CW + 1]) / 6.0;
        }
    }
    o
}

/// Letterbox and pillarbox detection: bars are dark in every sample. Returns x, y, w, h as fractions.
pub fn active_area(samples: &[f32], w: usize, h: usize) -> [f64; 4] {
    let mut max = vec![0f32; w * h];
    for s in samples.chunks_exact(w * h) {
        for (m, v) in max.iter_mut().zip(s) {
            if *v > *m {
                *m = *v;
            }
        }
    }
    let lit = |n: usize, get: &dyn Fn(usize) -> f32| (0..n).filter(|&i| get(i) > 34.0).count() as f64 > n as f64 * 0.12;
    let col = |x: usize| lit(h, &|y| max[y * w + x]);
    let line = |y: usize| lit(w, &|x| max[y * w + x]);
    let (mut l, mut r, mut t, mut b) = (0, w - 1, 0, h - 1);
    while l < r && !col(l) { l += 1 }
    while r > l && !col(r) { r -= 1 }
    while t < b && !line(t) { t += 1 }
    while b > t && !line(b) { b -= 1 }
    let (fw, fh) = (w as f64, h as f64);
    if ((r - l) as f64) < fw * 0.4 || ((b - t) as f64) < fh * 0.4 {
        return [0.0, 0.0, 1.0, 1.0];
    }
    let mut c = [l as f64 / fw, t as f64 / fh, (r - l + 1) as f64 / fw, (b - t + 1) as f64 / fh];
    if c[2] > 0.985 { c[0] = 0.0; c[2] = 1.0 }
    if c[3] > 0.985 { c[1] = 0.0; c[3] = 1.0 }
    c
}
