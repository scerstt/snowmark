//! The two hot loops: sum of absolute differences, and correlation sums.

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod imp {
    use core::arch::wasm32::*;
    #[inline(always)]
    fn load(s: &[f32]) -> v128 {
        // chunks_exact(4) guarantees four values
        debug_assert!(s.len() >= 4);
        unsafe { v128_load(s.as_ptr() as *const v128) }
    }
    #[inline(always)]
    fn hsum(v: v128) -> f32 {
        f32x4_extract_lane::<0>(v) + f32x4_extract_lane::<1>(v) + f32x4_extract_lane::<2>(v) + f32x4_extract_lane::<3>(v)
    }
    #[inline(always)]
    pub fn sad(a: &[f32], b: &[f32]) -> f32 {
        let n = a.len().min(b.len());
        let (a, b) = (&a[..n], &b[..n]);
        let mut s = f32x4_splat(0.0);
        let (ca, cb) = (a.chunks_exact(4), b.chunks_exact(4));
        let tail: f32 = ca.remainder().iter().zip(cb.remainder()).map(|(x, y)| (x - y).abs()).sum();
        for (x, y) in ca.zip(cb) {
            s = f32x4_add(s, f32x4_abs(f32x4_sub(load(x), load(y))));
        }
        hsum(s) + tail
    }
    #[inline(always)]
    pub fn corr(a: &[f32], b: &[f32], acc: &mut [f32; 3]) {
        let n = a.len().min(b.len());
        let (a, b) = (&a[..n], &b[..n]);
        let (mut aa, mut bb, mut ab) = (f32x4_splat(0.0), f32x4_splat(0.0), f32x4_splat(0.0));
        let (ca, cb) = (a.chunks_exact(4), b.chunks_exact(4));
        for (x, y) in ca.remainder().iter().zip(cb.remainder()) {
            acc[0] += x * x;
            acc[1] += y * y;
            acc[2] += x * y;
        }
        for (x, y) in ca.zip(cb) {
            let (x, y) = (load(x), load(y));
            aa = f32x4_add(aa, f32x4_mul(x, x));
            bb = f32x4_add(bb, f32x4_mul(y, y));
            ab = f32x4_add(ab, f32x4_mul(x, y));
        }
        acc[0] += hsum(aa);
        acc[1] += hsum(bb);
        acc[2] += hsum(ab);
    }
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
mod imp {
    pub fn sad(a: &[f32], b: &[f32]) -> f32 {
        a.iter().zip(b).map(|(x, y)| (x - y).abs()).sum()
    }
    pub fn corr(a: &[f32], b: &[f32], acc: &mut [f32; 3]) {
        for (x, y) in a.iter().zip(b) {
            acc[0] += x * x;
            acc[1] += y * y;
            acc[2] += x * y;
        }
    }
}

pub use imp::{corr, sad};
