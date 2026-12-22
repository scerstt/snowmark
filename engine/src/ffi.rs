//! Plain C-style exports, called from ui/js/engine.js. All pointers come from this module.

use crate::{active_area, Frame, Stream, KINDS, NB, THUMB};

pub struct Session {
    input: Vec<u8>,
    stream: Stream,
    t: Vec<f64>,
    score: Vec<f32>,
    detail: Vec<f32>,
    flags: Vec<u8>,
    parts: [Vec<f32>; KINDS],
    thumbs: Vec<f32>,
    gain: f32,
    map: [u8; NB],
}

#[no_mangle]
pub extern "C" fn session_new() -> *mut Session {
    Box::into_raw(Box::new(Session {
        input: vec![0; 640 * 480 * 4],
        stream: Stream::default(),
        t: vec![],
        score: vec![],
        detail: vec![],
        flags: vec![],
        parts: Default::default(),
        thumbs: vec![],
        gain: 1.0,
        map: [0; NB],
    }))
}

/// # Safety
/// `s` must come from `session_new` and not have been freed.
#[no_mangle]
pub unsafe extern "C" fn session_free(s: *mut Session) {
    drop(Box::from_raw(s));
}

/// Where to write the RGBA pixels before calling `session_push`.
/// # Safety
/// As `session_free`.
#[no_mangle]
pub unsafe extern "C" fn session_input(s: *mut Session) -> *mut u8 {
    (*s).input.as_mut_ptr()
}

/// # Safety
/// As `session_free`. `scale` is 1 for 320x240 input and 2 for 640x480.
#[no_mangle]
pub unsafe extern "C" fn session_push(s: *mut Session, t: f64, scale: usize) {
    let s = &mut *s;
    let f = Frame::new(&s.input, scale);
    s.stream.push(f, t);
}

/// # Safety
/// As `session_free`.
#[no_mangle]
pub unsafe extern "C" fn session_count(s: *const Session) -> usize {
    (*s).stream.records.len()
}

/// Damage map (40x30 bytes) of frame `i`, or null.
/// # Safety
/// As `session_free`.
#[no_mangle]
pub unsafe extern "C" fn session_map(s: *mut Session, i: usize) -> *const u8 {
    let s = &mut *s;
    let Some(r) = s.stream.records.get(i) else { return std::ptr::null() };
    s.map = r.map(s.gain);
    s.map.as_ptr()
}

/// Judges the recording and fills the output columns; returns the number of frames.
/// # Safety
/// As `session_free`.
#[no_mangle]
pub unsafe extern "C" fn session_finish(s: *mut Session, freeze_is_loss: u32, gain: f32) -> usize {
    let s = &mut *s;
    s.gain = gain;
    let judged = s.stream.judge(freeze_is_loss != 0, gain);
    let recs = &s.stream.records;
    s.t = recs.iter().map(|r| r.t).collect();
    s.detail = recs.iter().map(|r| r.detail).collect();
    s.thumbs = recs.iter().flat_map(|r| r.thumb).collect();
    s.score = judged.iter().map(|j| j.score).collect();
    s.flags = recs.iter().zip(&judged).map(|(r, j)| r.blank as u8 | (j.frozen as u8) << 1 | (j.no_colour as u8) << 2 | (r.dup as u8) << 3).collect();
    for (k, p) in s.parts.iter_mut().enumerate() {
        *p = judged.iter().map(|j| j.parts[k]).collect();
    }
    recs.len()
}

/// Output columns: 0 time (f64), 1 score, 2 detail, 3 flags (u8), 4 thumbnails, 5.. damage by kind.
/// # Safety
/// As `session_free`; valid until the next call on this session.
#[no_mangle]
pub unsafe extern "C" fn session_column(s: *const Session, which: usize) -> *const u8 {
    let s = &*s;
    match which {
        0 => s.t.as_ptr().cast(),
        1 => s.score.as_ptr().cast(),
        2 => s.detail.as_ptr().cast(),
        3 => s.flags.as_ptr(),
        4 => s.thumbs.as_ptr().cast(),
        k => s.parts.get(k - 5).map_or(std::ptr::null(), |p| p.as_ptr().cast()),
    }
}

/// Finds black bars. `samples` holds `n` luma pictures of 160x120; the answer is written to `out`.
/// # Safety
/// `samples` must hold n * 19200 values and `out` 4.
#[no_mangle]
pub unsafe extern "C" fn find_active_area(samples: *const f32, n: usize, out: *mut f64) {
    let r = active_area(std::slice::from_raw_parts(samples, n * 160 * 120), 160, 120);
    std::slice::from_raw_parts_mut(out, 4).copy_from_slice(&r);
}

/// Scratch memory for `find_active_area`, 8-byte aligned.
#[no_mangle]
pub extern "C" fn scratch(bytes: usize) -> *mut u8 {
    let v = vec![0u64; bytes.div_ceil(8)].into_boxed_slice();
    Box::into_raw(v).cast()
}

/// # Safety
/// `p` and `bytes` must match an earlier `scratch` call.
#[no_mangle]
pub unsafe extern "C" fn scratch_free(p: *mut u8, bytes: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(p.cast::<u64>(), bytes.div_ceil(8))));
}

const _: () = assert!(NB == 1200 && THUMB == 108);
