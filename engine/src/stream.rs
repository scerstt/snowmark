//! Scores a whole recording: frames go in one at a time, judgements come out at the end.

use crate::{detect, tune, Frame, KINDS, MW, NB, THUMB};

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
    pub map: Box<[u8; NB]>,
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
    map: Box<[u8; NB]>,
}

fn compare(cur: &Frame, prev: &Frame, prev2: Option<&Frame>) -> Scored {
    let mut layers = [[0f32; NB]; 4];
    let mut res = Scored { parts: [0.0; KINDS], damage: 0.0, detail: 0.0, map: Box::new([0; NB]) };
    let mv = detect::motion(cur, prev);
    res.detail = detect::snow(cur, prev, prev2, &mv, &mut layers[0]);
    detect::streaks(cur, prev, &mv, &mut layers[1]);
    detect::tearing(cur, prev, &mv, &mut layers[2]);
    detect::chroma(cur, prev, &mv, &mut layers[3]);
    let roll = if detect::rolled(cur, prev) { tune::ROLL_DAMAGE } else { 0.0 };
    for i in 0..NB {
        let v = [layers[0][i], layers[1][i], layers[2][i].max(roll), layers[3][i]];
        let d = 1.0 - v.iter().map(|x| 1.0 - x).product::<f32>();
        let sum: f32 = v.iter().sum();
        res.map[i] = (d * 255.0).round() as u8;
        res.damage += d / NB as f32;
        if sum > 0.0 {
            for k in 0..4 {
                res.parts[k] += d * v[k] / sum / NB as f32;
            }
        }
    }
    res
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
            Some(Scored { parts, damage: 1.0, detail: 0.0, map: Box::new([255; NB]) })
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
                r.map = s.map.clone();
            }
            self.opening = false;
        }
        let s = scored.unwrap_or(Scored { parts: [0.0; KINDS], damage: 0.0, detail: 0.0, map: Box::new([0; NB]) });
        self.records.push(Record { t, thumb: f.thumb, parts: s.parts, damage: s.damage, detail: s.detail, sat: f.sat, blank, dup: false, frozen: 0.0, change, map: s.map });
        self.last_record = self.records.len() - 1;
        self.before = self.last.replace(f);
    }

    /// Second pass over the whole recording: judgements that need context.
    pub fn judge(&self, freeze_is_loss: bool) -> Vec<Judged> {
        let recs = &self.records;
        let mut sats: Vec<f32> = recs.iter().filter(|r| !r.blank).map(|r| r.sat).collect();
        sats.sort_unstable_by(f32::total_cmp);
        let normal = if sats.is_empty() { 0.0 } else { sats[(sats.len() as f64 * 0.75) as usize] };
        let mut out: Vec<Judged> = recs
            .iter()
            .map(|r| {
                let (mut d, mut parts) = (r.damage, r.parts);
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

const _: () = assert!(MW * 2 == crate::BW);
