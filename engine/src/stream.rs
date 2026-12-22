//! Scores a whole recording: frames go in one at a time, judgements come out at the end.

use crate::{detect, ramp, tune, Frame, BH, BW, KINDS, MH, MW, NB, THUMB};

#[derive(Clone)]
pub struct Record {
    pub t: f64,
    pub thumb: [f32; THUMB],
    pub parts: [f32; KINDS],
    pub damage: f32,
    pub detail: f32,
    pub sat: f32,
    pub blank: bool,
    pub dup: bool,
    /// How long the picture has been standing still, in seconds.
    pub frozen: f64,
    pub change: f32,
    pub layers: Layers,
}

/// What each detector found, kept so a frame can be judged again at a different gain.
/// Values are bytes; long recordings hold tens of thousands of these.
#[derive(Clone)]
pub struct Layers {
    /// Unexplained grain, in fifths of a grey level.
    grain: Box<[u8; NB]>,
    streaks: Box<[u8; NB]>,
    /// Tearing, bars and roll, which always span the full width.
    rows: [u8; BH],
    colour: Box<[u8; MW * MH]>,
}

impl Layers {
    fn empty() -> Layers {
        Layers { grain: Box::new([0; NB]), streaks: Box::new([0; NB]), rows: [0; BH], colour: Box::new([0; MW * MH]) }
    }

    /// Damage by kind for one block. `gain`: see [`Stream::judge`].
    fn block(&self, i: usize, gain: f32) -> [f32; 4] {
        let (y, x) = (i / BW, i % BW);
        [
            ramp(self.grain[i] as f32 / 5.0 / gain, tune::SNOW),
            self.streaks[i] as f32 / 255.0,
            self.rows[y] as f32 / 255.0,
            self.colour[(y / 2) * MW + x / 2] as f32 / 255.0,
        ]
    }
}

/// Combines the kinds of damage in one block into a total and each kind's share of it.
fn combine(v: [f32; 4]) -> (f32, [f32; 4]) {
    let d = 1.0 - v.iter().map(|x| 1.0 - x).product::<f32>();
    let sum: f32 = v.iter().sum();
    (d, if sum > 0.0 { v.map(|x| d * x / sum) } else { [0.0; 4] })
}

impl Record {
    /// Damage map, 40x30 blocks, 0-255.
    pub fn map(&self, gain: f32) -> [u8; NB] {
        if self.blank {
            return [255; NB];
        }
        std::array::from_fn(|i| (combine(self.layers.block(i, gain)).0 * 255.0).round() as u8)
    }

    /// Damage and its parts at a given gain.
    fn at_gain(&self, gain: f32) -> (f32, [f32; KINDS]) {
        if self.blank || (gain - 1.0).abs() < 0.02 {
            return (self.damage, self.parts);
        }
        let (mut damage, mut parts) = (0f32, [0f32; KINDS]);
        for i in 0..NB {
            let (d, p) = combine(self.layers.block(i, gain));
            damage += d / NB as f32;
            for k in 0..4 {
                parts[k] += p[k] / NB as f32;
            }
        }
        (damage, parts)
    }
}

/// Final verdict on one frame.
#[derive(Clone, Copy)]
pub struct Judged {
    pub score: f32,
    pub parts: [f32; KINDS],
    pub frozen: bool,
    pub no_colour: bool,
}

/// Duplicate frames (30 fps content in a 60 fps recording) inherit the score of their original, and
/// never serve as a motion reference: a copy would "vouch" for its own static.
#[derive(Default)]
pub struct Stream {
    pub records: Vec<Record>,
    last: Option<Frame>,
    before: Option<Frame>,
    /// Index of the record for `last`.
    last_record: usize,
    still_since: Option<f64>,
    /// The opening frame has nothing to compare with, so it borrows its neighbour's result.
    opening: bool,
}

struct Scored {
    parts: [f32; KINDS],
    damage: f32,
    detail: f32,
    layers: Layers,
}

fn compare(cur: &Frame, prev: &Frame, prev2: Option<&Frame>) -> Scored {
    let mv = detect::motion(cur, prev);
    let (mut grain, mut streaks) = ([0f32; NB], [0f32; NB]);
    let (mut tears, mut bars) = ([0f32; BH], [0f32; BH]);
    let mut colour = [0f32; MW * MH];
    let detail = detect::snow(cur, prev, prev2, &mv, &mut grain);
    detect::streaks(cur, prev, &mv, &mut streaks);
    detect::tearing(cur, prev, &mv, &mut tears);
    detect::bars(cur, prev, prev2, &mv, &mut bars);
    detect::chroma(cur, prev, &mv, &mut colour);
    let roll = if detect::rolled(cur, prev) { tune::ROLL_DAMAGE } else { 0.0 };
    let rows: [f32; BH] = std::array::from_fn(|y| tears[y].max(bars[y]).max(roll));
    let (mut damage, mut parts) = (0f32, [0f32; KINDS]);
    for i in 0..NB {
        let (y, x) = (i / BW, i % BW);
        let (d, p) = combine([ramp(grain[i], tune::SNOW), streaks[i], rows[y], colour[(y / 2) * MW + x / 2]]);
        damage += d / NB as f32;
        for k in 0..4 {
            parts[k] += p[k] / NB as f32;
        }
    }
    let byte = |v: f32| (v * 255.0).round() as u8;
    let layers = Layers { grain: Box::new(grain.map(|v| (v * 5.0).round() as u8)), streaks: Box::new(streaks.map(byte)), rows: rows.map(byte), colour: Box::new(colour.map(byte)) };
    Scored { parts, damage, detail, layers }
}

impl Stream {
    pub fn push(&mut self, f: Frame, t: f64) {
        let mut change = 0.0;
        if let Some(last) = &self.last {
            let (dup, mad) = f.same_as(last);
            change = mad;
            if dup {
                let base = &self.records[self.last_record];
                let since = *self.still_since.get_or_insert(base.t);
                let rec = Record { t, thumb: f.thumb, dup: true, frozen: t - since, change, ..base.clone() };
                self.records.push(rec);
                return;
            }
        }
        self.still_since = None;
        let blank = f.is_blank();
        let scored = if blank {
            let mut parts = [0.0; KINDS];
            parts[4] = 1.0;
            Some(Scored { parts, damage: 1.0, detail: 0.0, layers: Layers::empty() })
        } else {
            self.last.as_ref().map(|p| compare(&f, p, self.before.as_ref()))
        };
        if scored.is_none() {
            self.opening = true;
        } else if self.opening {
            let s = scored.as_ref().unwrap();
            for r in self.records.iter_mut().filter(|r| !r.blank) {
                r.parts = s.parts;
                r.damage = s.damage;
                r.detail = s.detail;
                r.layers = s.layers.clone();
            }
            self.opening = false;
        }
        let s = scored.unwrap_or(Scored { parts: [0.0; KINDS], damage: 0.0, detail: 0.0, layers: Layers::empty() });
        self.records.push(Record { t, thumb: f.thumb, parts: s.parts, damage: s.damage, detail: s.detail, sat: f.sat, blank, dup: false, frozen: 0.0, change, layers: s.layers });
        self.last_record = self.records.len() - 1;
        self.before = self.last.replace(f);
    }

    /// Second pass over the whole recording: judgements that need context.
    /// `gain` is how strongly this source renders fine detail relative to the source it is compared with:
    /// a flatter or softer picture also hides its static, which must not count in its favour.
    /// Use 1 to judge it on its own.
    pub fn judge(&self, freeze_is_loss: bool, gain: f32) -> Vec<Judged> {
        let recs = &self.records;
        let mut sats: Vec<f32> = recs.iter().filter(|r| !r.blank).map(|r| r.sat).collect();
        sats.sort_unstable_by(f32::total_cmp);
        let normal = if sats.is_empty() { 0.0 } else { sats[(sats.len() as f64 * 0.75) as usize] };
        let mut out: Vec<Judged> = recs
            .iter()
            .map(|r| {
                let (mut d, mut parts) = r.at_gain(gain);
                let no_colour = !r.blank && normal > 6.0 && r.sat < normal * 0.2;
                if no_colour {
                    let worse = 1.0 - (1.0 - d) * (1.0 - tune::COLOUR_LOSS_WEIGHT);
                    parts[3] += worse - d;
                    d = worse;
                }
                Judged { score: (100.0 * (1.0 - d)).clamp(0.0, 100.0), parts, frozen: false, no_colour }
            })
            .collect();
        if freeze_is_loss {
            // Only a picture that was moving can freeze; a quad on the bench is simply still.
            let (mut lively, mut i) = (0f32, 0);
            while i < recs.len() {
                if !recs[i].dup {
                    lively = lively * 0.8 + recs[i].change * 0.2;
                    i += 1;
                    continue;
                }
                let end = recs[i..].iter().position(|r| !r.dup).map_or(recs.len(), |n| i + n);
                if lively > 2.0 && recs[end - 1].frozen > tune::FREEZE_SECONDS {
                    for o in &mut out[i..end] {
                        *o = Judged { score: 0.0, parts: [0.0, 0.0, 0.0, 0.0, 1.0], frozen: true, no_colour: o.no_colour };
                    }
                }
                i = end;
            }
        }
        out
    }
}

const _: () = assert!(MW * 2 == BW && MH * 2 == BH);
