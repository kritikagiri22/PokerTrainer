//! What a pot that reaches the flop is worth to each hand: the postflop model.
//!
//! A preflop solve can't play the flop, turn and river, so each hand's share of the pot comes
//! from a model. Raw all-in equity gets the important things wrong: position is worth a lot,
//! a hand that dominates another wins more than its equity (it gets paid off, the weaker hand
//! folds or pays), close matchups are closer to even than their equity, and pairs and suited
//! hands play better than offsuit junk. The calibrated model gives the out-of-position player
//! `o`, holding class `a` against class `b` in position, this share of the pot:
//!
//! ```text
//! share_o(a, b) = 1/2 + alpha * x + cubic * x^3 - position + initiative + play(a) - play(b)
//! ```
//!
//! where `x = equity(a, b) - 1/2`, and the in-position player the rest, so no money is created.
//! `position` is what being last to act is worth, `initiative` is ± for the preflop raiser, and
//! `play` scores a hand's playability from four features (suited, pair, straight potential,
//! kicker height). Everything goes back to raw equity as the stack-to-pot ratio goes to zero,
//! where the hand is simply all-in.
//!
//! The numbers are fit to postflop solves: every hand class's average share of the pot against
//! what the model predicts from its preflop equity against each hand in the other range, one fit
//! per pot type and stack depth, each an anchor at its stack-to-pot ratio ([`ANCHORS`]). At
//! 100bb, eleven spots on 9 to 18 flops each: six with hand-written ranges (BTN and CO opens
//! against the BB, CO against a BTN call, SB against the BB, and 3-bet pots between BB and BTN and
//! BTN and CO) and five blind and button pots with both ranges from the 100bb chart (BTN and SB
//! opens called by the BB, and 3-bet pots BB vs BTN, SB vs BTN and BB vs SB). At 40bb and 200bb,
//! the same five chart pots from that depth's chart on 25 flops each, with the library's bet tree
//! for their stack-to-pot ratio, pooled over two rounds (the charts the 100bb fit made, and the
//! charts the first 40bb and 200bb fit made). That gives anchors at ratios from about 1.5 to 34, and the model
//! reads between them on a log scale. The fits explain 84% to 93% of the variance between hand
//! classes; `scripts/fit_realization.py` reproduces them, and `--check` compares a chart's own
//! pots with the model (the gate a chart passes before it feeds the solution library). Fit at
//! 100bb only, the model was off by up to 7.6% of the pot in 40bb 3-bet pots.
//!
//! Three-way pots use three-way all-in equity, plus two thirds of the heads-up position edge
//! (from the first player to act to the last) and of the playability difference.
//!
//! Raked games get a correction on top, fit to published raked charts rather than to postflop
//! solves. With the rake charged in full (the expected rake: the rate times the pot the flop
//! pot is expected to grow to, capped) and the fit above, the raked 100bb chart plays much
//! tighter than published raked charts in the blind and button spots: the BB defends 42% against
//! a BTN open where they give 52% to 58%, though the raked postflop solves the model can be
//! checked against do take about that much rake. So at 5% rake the model charges half the
//! expected rake ([`RAKE_IMPACT`]), puts the position edge at 0.030 of the pot in single-raised
//! pots (fit: 0.052) and 0.075 in 3-bet pots (0.058), and drops the 3-bet pot's initiative term
//! (0.041). Those four numbers are the best fit to the published bands in
//! `web/data/preflop/reference.json` over a grid of solves. Below 5% the correction is scaled
//! down in proportion to the rate ([`rake_weight`]), and without rake there is none.

use super::cards::{classes, Shape, NUM_CLASSES};

/// Model parameters at one stack-to-pot ratio.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params {
    pub alpha: f64,
    /// Weight of the cubed equity edge, `(equity - 1/2)^3`: lopsided matchups are won by more
    /// than close ones.
    pub cubic: f64,
    pub position: f64,
    pub initiative: f64,
    /// Weights of the playability features: suited, pair, straight potential, kicker height.
    pub play: [f64; 4],
}

const ALL_IN: Params = Params { alpha: 1.0, cubic: 0.0, position: 0.0, initiative: 0.0, play: [0.0; 4] };

/// Which pot an anchor was fit on. The raked-game correction differs between them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    SingleRaised,
    ThreeBet,
}

/// The model fit at one stack-to-pot ratio: one pot type at one stack depth.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Anchor {
    pub spr: f64,
    pub kind: Kind,
    pub params: Params,
}

/// The fits, by stack-to-pot ratio (`scripts/fit_realization.py` prints this list).
pub const ANCHORS: &[Anchor] = &[
    // 3bp at 40bb, R2 0.93
    Anchor { spr: 1.54, kind: Kind::ThreeBet, params: Params { alpha: 0.393, cubic: 10.817, position: 0.0149, initiative: 0.0540, play: [0.060, 0.146, 0.031, 0.162] } },
    // 3bp at 100bb, R2 0.88
    Anchor { spr: 4.66, kind: Kind::ThreeBet, params: Params { alpha: 0.419, cubic: 20.316, position: 0.0580, initiative: 0.0414, play: [0.043, 0.124, 0.051, -0.030] } },
    // srp at 40bb, R2 0.88
    Anchor { spr: 6.49, kind: Kind::SingleRaised, params: Params { alpha: 0.328, cubic: 16.828, position: 0.0512, initiative: 0.0141, play: [0.090, 0.117, 0.045, 0.131] } },
    // 3bp at 200bb, R2 0.84
    Anchor { spr: 9.64, kind: Kind::ThreeBet, params: Params { alpha: 0.000, cubic: 16.975, position: 0.0548, initiative: 0.0295, play: [0.087, 0.201, 0.041, 0.156] } },
    // srp at 100bb, R2 0.84
    Anchor { spr: 16.75, kind: Kind::SingleRaised, params: Params { alpha: 0.373, cubic: 15.465, position: 0.0520, initiative: 0.0063, play: [0.057, 0.168, 0.034, 0.040] } },
    // srp at 200bb, R2 0.89
    Anchor { spr: 34.37, kind: Kind::SingleRaised, params: Params { alpha: 0.193, cubic: 17.472, position: 0.0496, initiative: 0.0121, play: [0.094, 0.134, 0.036, 0.154] } },
];

/// The rake rate the raked-game correction is fit at, and from which it applies in full.
pub const RAKE_REFERENCE_RATE: f64 = 0.05;

/// The share of the expected rake the model charges at the reference rate.
pub const RAKE_IMPACT: f64 = 0.5;

/// Position and initiative in raked games at the reference rate: (3-bet pots, single-raised pots).
const RAKED_POSITION: (f64, f64) = (0.075, 0.030);
const RAKED_INITIATIVE: (f64, f64) = (0.0, 0.0063);

/// How much of the raked-game correction applies at a rake rate: none without rake, all of it
/// from [`RAKE_REFERENCE_RATE`] up, in proportion in between.
pub fn rake_weight(rate: f64) -> f64 {
    (rate / RAKE_REFERENCE_RATE).clamp(0.0, 1.0)
}

/// The share of the expected rake the model charges with the correction at `weight`.
pub fn rake_impact(weight: f64) -> f64 {
    1.0 - (1.0 - RAKE_IMPACT) * weight
}

fn lerp(a: &Params, b: &Params, t: f64) -> Params {
    let m = |x: f64, y: f64| x + (y - x) * t;
    let mut play = [0.0; 4];
    for i in 0..4 {
        play[i] = m(a.play[i], b.play[i]);
    }
    Params { alpha: m(a.alpha, b.alpha), cubic: m(a.cubic, b.cubic), position: m(a.position, b.position), initiative: m(a.initiative, b.initiative), play }
}

/// The calibrated parameters at a stack-to-pot ratio: linear from all-in to the lowest anchor,
/// then linear in log(SPR) from anchor to anchor, and constant beyond the highest.
pub fn params(spr: f64) -> Params {
    params_raked(spr, 0.0)
}

/// An anchor's parameters with the raked-game correction at `weight` (from [`rake_weight`]).
fn raked(anchor: &Anchor, weight: f64) -> Params {
    let mut p = anchor.params;
    let (position, initiative) = match anchor.kind {
        Kind::ThreeBet => (RAKED_POSITION.0, RAKED_INITIATIVE.0),
        Kind::SingleRaised => (RAKED_POSITION.1, RAKED_INITIATIVE.1),
    };
    p.position += (position - p.position) * weight;
    p.initiative += (initiative - p.initiative) * weight;
    p
}

/// [`params`] with the raked-game correction at `weight` (from [`rake_weight`]).
pub fn params_raked(spr: f64, weight: f64) -> Params {
    let first = &ANCHORS[0];
    let last = &ANCHORS[ANCHORS.len() - 1];
    if spr <= 0.0 {
        return ALL_IN;
    }
    if spr < first.spr {
        return lerp(&ALL_IN, &raked(first, weight), spr / first.spr);
    }
    for w in ANCHORS.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        if spr < b.spr {
            let t = (spr.ln() - a.spr.ln()) / (b.spr.ln() - a.spr.ln());
            return lerp(&raked(a, weight), &raked(b, weight), t);
        }
    }
    raked(last, weight)
}

/// The four playability features of a class: suited, pair, straight potential (share of the
/// four most a hand can be part of), kicker height (0 for a deuce, 1 for an ace).
pub fn features(class: usize) -> [f64; 4] {
    let c = &classes()[class];
    let pair = c.shape == Shape::Pair;
    let suited = c.shape == Shape::Suited;
    let mut straights = 0;
    if !pair {
        // Ranks 1 (ace low) to 14 (ace high); count the 5-card straights containing both cards.
        let (r1, r2) = (c.hi as i32 + 2, c.lo as i32 + 2);
        let has = |lo: i32, r: i32| (lo..lo + 5).contains(&r) || (r == 14 && lo == 1);
        for lo in 1..=10 {
            if has(lo, r1) && has(lo, r2) {
                straights += 1;
            }
        }
    }
    [suited as i32 as f64, pair as i32 as f64, straights as f64 / 4.0, c.lo as f64 / 12.0]
}

/// `play(a)` for every class at a stack-to-pot ratio.
pub fn playability(p: &Params) -> [f32; NUM_CLASSES] {
    let mut out = [0.0; NUM_CLASSES];
    for (a, v) in out.iter_mut().enumerate() {
        let f = features(a);
        *v = (0..4).map(|i| p.play[i] * f[i]).sum::<f64>() as f32;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preflop::cards::class_index;

    /// The 100bb anchor of a pot type.
    fn anchor(kind: Kind) -> &'static Anchor {
        let near = if kind == Kind::ThreeBet { 4.66 } else { 16.75 };
        ANCHORS.iter().filter(|a| a.kind == kind).min_by(|a, b| (a.spr - near).abs().total_cmp(&(b.spr - near).abs())).unwrap()
    }

    #[test]
    fn interpolation() {
        assert_eq!(params(0.0), ALL_IN);
        assert!(ANCHORS.windows(2).all(|w| w[0].spr < w[1].spr), "anchors sorted by SPR");
        let first = &ANCHORS[0];
        let last = &ANCHORS[ANCHORS.len() - 1];
        for a in ANCHORS {
            assert_eq!(params(a.spr), a.params);
        }
        assert_eq!(params(last.spr * 3.0), last.params);
        let mid = params(first.spr / 2.0);
        assert!((mid.alpha - (1.0 + first.params.alpha) / 2.0).abs() < 1e-9);
        assert!((mid.cubic - first.params.cubic / 2.0).abs() < 1e-9);
        // Halfway between two anchors in log(SPR).
        let (a, b) = (&ANCHORS[0], &ANCHORS[1]);
        let geo = params((a.spr * b.spr).sqrt());
        assert!((geo.position - (a.params.position + b.params.position) / 2.0).abs() < 1e-9);
    }

    #[test]
    fn raked_correction() {
        assert_eq!(rake_weight(0.0), 0.0);
        assert_eq!(rake_weight(0.025), 0.5);
        assert_eq!(rake_weight(0.1), 1.0);
        assert_eq!(rake_impact(0.0), 1.0);
        assert_eq!(rake_impact(1.0), RAKE_IMPACT);
        for spr in [0.0, 2.0, 4.66, 9.0, 16.75, 30.0] {
            assert_eq!(params_raked(spr, 0.0), params(spr));
        }
        let p3 = anchor(Kind::ThreeBet);
        let p1 = anchor(Kind::SingleRaised);
        assert!((params_raked(p1.spr, 1.0).position - RAKED_POSITION.1).abs() < 1e-12);
        assert!((params_raked(p3.spr, 1.0).initiative - RAKED_INITIATIVE.0).abs() < 1e-12);
        let half = params_raked(p1.spr, 0.5);
        assert!((half.position - (p1.params.position + RAKED_POSITION.1) / 2.0).abs() < 1e-12);
        // Only position and initiative change.
        assert_eq!(params_raked(p3.spr, 1.0).alpha, p3.params.alpha);
        assert_eq!(params_raked(p1.spr, 1.0).play, p1.params.play);
        assert_eq!(params_raked(0.0, 1.0), ALL_IN);
    }

    #[test]
    fn feature_values() {
        let f = |s: &str| features(class_index(s).unwrap());
        assert_eq!(f("76s"), [1.0, 0.0, 1.0, 4.0 / 12.0]);
        assert_eq!(f("AKo"), [0.0, 0.0, 0.25, 11.0 / 12.0]);
        assert_eq!(f("A5s"), [1.0, 0.0, 0.25, 3.0 / 12.0]);
        assert_eq!(f("QQ"), [0.0, 1.0, 0.0, 10.0 / 12.0]);
        assert_eq!(f("72o"), [0.0, 0.0, 0.0, 0.0]);
    }
}
