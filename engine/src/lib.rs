//! Frame integrity engine.
//!
//! Every frame is reduced to 320x240 (one analog field's worth of lines) and split into
//! 40x30 blocks. Each block gets a damage value 0..1; integrity = 100 * (1 - mean damage),
//! i.e. the share of the picture that is intact.
//!
//! The central problem is telling interference from detail: grass and static are both busy.
//! Detail moves coherently from frame to frame, interference does not. So everything is
//! compared with the motion-compensated previous frame, and only what cannot be
//! explained by it counts as damage.

mod detect;
mod ffi;
mod frame;
mod simd;
mod stream;

pub use frame::{active_area, Frame};
pub use stream::{Judged, Record, Stream};

pub const W: usize = 320;
pub const H: usize = 240;
pub const BW: usize = 40;
pub const BH: usize = 30;
pub const NB: usize = BW * BH;
/// Motion grid: 16x16 pixel cells.
pub const MW: usize = 20;
pub const MH: usize = 15;
/// Chroma plane size.
pub const CW: usize = 80;
pub const CH: usize = 60;
/// Coarse luma thumbnail used to line recordings up in time.
pub const THUMB: usize = 12 * 9;
/// Static, streaks, tearing, colour, lost.
pub const KINDS: usize = 5;

/// Tunable thresholds.
pub mod tune {
    /// Unexplained grain in grey levels (0-255): just visible .. unreadable.
    pub const SNOW: (f32, f32) = (2.5, 26.0);
    pub const STREAK_LEVEL: f32 = 26.0;
    pub const STREAK_RUN: usize = 7;
    /// Line displacement in pixels of a 320-wide picture.
    pub const TEAR: (f32, f32) = (1.2, 5.0);
    /// Sudden brightness change of a full-width band, in grey levels.
    pub const BAR: (f32, f32) = (12.0, 50.0);
    pub const CHROMA: (f32, f32) = (3.0, 22.0);
    pub const CHROMA_WEIGHT: f32 = 0.35;
    pub const COLOUR_LOSS_WEIGHT: f32 = 0.35;
    pub const ROLL_DAMAGE: f32 = 0.8;
    pub const FREEZE_SECONDS: f64 = 0.25;
}

/// 0 at the low end of `range`, 1 at the high end.
pub(crate) fn ramp(v: f32, range: (f32, f32)) -> f32 {
    ((v - range.0) / (range.1 - range.0)).clamp(0.0, 1.0)
}
