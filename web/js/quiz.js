// The Daily quiz: decisions from the solved library where the solver plays a hand unlike most
// hands of its type and unlike most hands with about the same equity. A call where they fold, a
// raise where they fold or call, a check where they bet. Hand type and equity don't explain those
// plays, so they're the ones worth a puzzle: the coach says what does (blockers, draws, what the
// other player holds).
//
// Each day has its own set, picked from the date out of whatever the library has solved, so the
// quiz grows with the library. No DOM here: quizview.js draws the tab and quizlog.js keeps your
// answers.

import { nodeHands, rangeFrequencies } from "./data.js";
import { handFeatures, CATEGORY } from "./simplify.js";
import { shuffleSuits } from "./flops.js";
import { handClass } from "./cards.js";
import { grade } from "./progress.js";
import { PER_DAY } from "./quizlog.js";

const BATCH = 6; // flops read at a time while looking for a set
const MAX_FLOPS = 36; // and at most this many for one set
const ENOUGH = 10; // puzzles found before the set is picked from them

/**
 * What makes a puzzle. The hand plays one action at least 80% of the time (`pure`). Most of the
 * rest of its hand type plays another way (55% or more, `typeUsual`) and at most 30% plays like it
 * (`typePlay`). The same goes for the hands within 4 points of its equity (`near`, 45% and 40%).
 * Playing it like the rest is graded a mistake and costs at least 2.5% of the pot (`cost`). The
 * decision comes up at least 4% of the time (`line`) and the hand gets there at least 20% of the
 * time (`reach`), so it's a spot you'll see. A hand's own class (all its combos) is left out of
 * both comparisons.
 */
export const RULES = {
  pure: 0.8, typeUsual: 0.55, typePlay: 0.3, minType: 8,
  near: 0.04, nearUsual: 0.45, nearPlay: 0.4, minNear: 3,
  cost: 0.025, line: 0.04, reach: 0.2,
};

const AGGRESSIVE = new Set(["bet", "raise", "allin"]);
const VALUE = new Set(["strong", "overpair", "tpgk", "tpwk"]);

/** What a puzzle's play is, against what the rest do. */
export const KINDS = {
  call: { name: "A call", text: "calls where most hands like it fold" },
  fold: { name: "A fold", text: "folds where most hands like it go on" },
  bluff: { name: "A bet or raise", text: "bets or raises where most hands like it don't" },
  value: { name: "Fast play", text: "bets or raises a made hand where most hands like it don't" },
  slowplay: { name: "A slowplay", text: "checks or calls a made hand where most hands like it bet or raise" },
  passive: { name: "Holding back", text: "checks or calls where most hands like it bet or raise" },
  size: { name: "A different size", text: "picks a size most hands like it don't" },
};

/** The kind of a puzzle (a KINDS key) from the hand's play, the others' usual play and its hand type. */
export function kindOf(actions, play, usual, cat) {
  const p = actions[play].type;
  const u = actions[usual].type;
  if (p === "fold") return "fold";
  if (AGGRESSIVE.has(p)) return AGGRESSIVE.has(u) ? "size" : VALUE.has(cat) ? "value" : "bluff";
  if (p === "call" && u === "fold") return "call";
  return VALUE.has(cat) ? "slowplay" : "passive";
}

/** A random number generator seeded by a text: the same text gives the same numbers. */
export function seeded(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  let s = h >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The flops a set's puzzles are looked for on, in order: [{spot, flop}] with the flop in random
 * suits. Spots come up by how often they're played, square-rooted so the rarer pots get a turn
 * too, and no flop of a spot comes up twice. `seed` is like "2026-11-30".
 */
export function flopOrder(spots, seed, n = MAX_FLOPS) {
  const random = seeded(`quiz|${seed}`);
  const pool = spots
    .filter((s) => s.flops.length)
    .map((spot) => ({ spot, left: spot.flops.map((f) => f.flop), w: Math.sqrt(spot.share > 0 ? spot.share : 0.005) }));
  const out = [];
  while (out.length < n) {
    const live = pool.filter((p) => p.left.length);
    if (!live.length) break;
    let r = random() * live.reduce((sum, p) => sum + p.w, 0);
    const p = live.find((x) => (r -= x.w) < 0) || live[live.length - 1];
    const [flop] = p.left.splice(Math.floor(random() * p.left.length), 1);
    out.push({ spot: p.spot, flop: shuffleSuits(flop, random) });
  }
  return out;
}

/** How often each decision of a solved flop comes up: the share of the ranges that play to it, by key. */
export function lineOdds(sol, handsOf = nodeHands) {
  const out = new Map([["", 1]]);
  for (const node of [...sol.nodes].sort((a, b) => a.path.length - b.path.length)) {
    const here = out.get(node.key);
    if (here === undefined) continue;
    const { freq } = rangeFrequencies(handsOf(node), node.actions.length);
    node.children.forEach((child, i) => child && out.set(child.key, here * freq[i]));
  }
  return out;
}

const argmax = (xs) => xs.reduce((best, x, i) => (x > xs[best] ? i : best), 0);

/** The reach-weighted mix of `hands` (nodeHands rows) per action, and their combos: {f, w}. */
function mix(hands, k) {
  const f = new Array(k).fill(0);
  let w = 0;
  for (const h of hands) {
    w += h.reach;
    for (let a = 0; a < k; a++) f[a] += h.reach * h.strat[a];
  }
  return { f: f.map((x) => (w > 0 ? x / w : 0)), w };
}

/**
 * How the others play at a decision, against one hand: the rest of its hand type and the hands
 * within `rules.near` of its equity, its own class left out of both.
 * {cat, type: {f, w, n}, near: {f, w, lo, hi}} (f: frequency per action; w: combos).
 */
export function others(node, board, combo, hands = nodeHands(node), rules = RULES) {
  const k = node.actions.length;
  const cls = handClass(combo);
  const me = hands.find((h) => h.combo === combo);
  const cat = handFeatures(combo, board).cat;
  const rest = hands.filter((h) => handClass(h.combo) !== cls);
  const sameType = rest.filter((h) => handFeatures(h.combo, board).cat === cat);
  const eq = me?.eq;
  const near = eq == null ? [] : rest.filter((h) => h.eq != null && Math.abs(h.eq - eq) <= rules.near);
  return {
    cat,
    type: { ...mix(sameType, k), n: sameType.length },
    near: { ...mix(near, k), lo: eq == null ? null : Math.max(0, eq - rules.near), hi: eq == null ? null : Math.min(1, eq + rules.near) },
  };
}

/**
 * The puzzles on a solved flop: [{spot, flop, path, combo, cls, cat, kind, play, usual, score}],
 * best first. `play` is the solver's action with the hand and `usual` the one most of the others
 * take (action labels). One puzzle per hand class at a decision: its combo that loses the most by
 * playing like the rest.
 */
export function findPuzzles(sol, spotId, rules = RULES) {
  const board = sol.flop;
  const cache = new Map();
  const handsOf = (node) => {
    if (!cache.has(node)) cache.set(node, nodeHands(node));
    return cache.get(node);
  };
  const odds = lineOdds(sol, handsOf);
  const best = new Map(); // node key | class -> puzzle
  for (const node of sol.nodes) {
    const k = node.actions.length;
    const line = odds.get(node.key) || 0;
    if (k < 2 || line < rules.line) continue;
    const hands = handsOf(node);
    // The hand types once per decision, with each class's share, so leaving a class out is cheap.
    const types = new Map();
    for (const h of hands) {
      h.cat = handFeatures(h.combo, board).cat;
      h.cls = handClass(h.combo);
      let t = types.get(h.cat);
      if (!t) types.set(h.cat, (t = { all: { f: new Array(k).fill(0), w: 0, n: 0 }, byCls: new Map() }));
      let c = t.byCls.get(h.cls);
      if (!c) t.byCls.set(h.cls, (c = { f: new Array(k).fill(0), w: 0, n: 0 }));
      for (const into of [t.all, c]) {
        into.w += h.reach;
        into.n += 1;
        for (let a = 0; a < k; a++) into.f[a] += h.reach * h.strat[a];
      }
    }
    for (const h of hands) {
      if (h.reach < rules.reach || h.eq == null) continue;
      const play = argmax(h.strat);
      if (h.strat[play] < rules.pure) continue;
      const t = types.get(h.cat);
      const c = t.byCls.get(h.cls);
      const tn = t.all.n - c.n;
      const tw = t.all.w - c.w;
      if (tn < rules.minType || tw <= 0) continue;
      const typeF = t.all.f.map((x, a) => (x - c.f[a]) / tw);
      const usual = argmax(typeF);
      if (usual === play || typeF[usual] < rules.typeUsual || typeF[play] > rules.typePlay || h.strat[usual] >= 0.2) continue;
      const top = Math.max(...h.ev);
      const lossBb = Math.max(0, top - h.ev[usual]);
      if (lossBb < rules.cost * node.pot_bb || grade(lossBb, node.pot_bb, h.strat[usual]).cls === "good") continue;
      const near = mix(hands.filter((x) => x.cls !== h.cls && x.eq != null && Math.abs(x.eq - h.eq) <= rules.near), k);
      if (near.w < rules.minNear || near.f[play] > rules.nearPlay || near.f[usual] < rules.nearUsual) continue;
      const surprise = (typeF[usual] - typeF[play] + near.f[usual] - near.f[play]) / 2;
      const cost = Math.min(lossBb / node.pot_bb, 0.2) / 0.2;
      const score = surprise * (0.3 + 0.7 * cost) * Math.sqrt(Math.min(1, line) * Math.min(1, h.reach));
      const id = `${node.key}|${h.cls}`;
      const had = best.get(id);
      if (had && had.lossBb >= lossBb) continue;
      best.set(id, {
        spot: spotId, flop: sol.flop, path: node.path, combo: h.combo, cls: h.cls, cat: h.cat,
        kind: kindOf(node.actions, play, usual, h.cat), play: node.labels[play], usual: node.labels[usual],
        lossBb: Math.round(lossBb * 100) / 100, score: Math.round(score * 1e4) / 1e4,
      });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

/**
 * A set of up to `n` puzzles from those found, the best first: one per flop, at most two per spot
 * and two of a kind while there are enough to choose from.
 */
export function pickSet(found, n = PER_DAY) {
  const sorted = [...found].sort((a, b) => b.score - a.score);
  const out = [];
  const tries = [{ spot: 2, kind: 2 }, { spot: 2, kind: n }, { spot: n, kind: n }];
  for (const lim of tries) {
    for (const p of sorted) {
      if (out.length >= n) break;
      if (out.includes(p) || out.some((x) => x.spot === p.spot && x.flop === p.flop)) continue;
      if (out.filter((x) => x.spot === p.spot).length >= lim.spot) continue;
      if (out.filter((x) => x.kind === p.kind).length >= lim.kind) continue;
      out.push(p);
    }
  }
  return out;
}

/**
 * Finds a set of puzzles for `seed`: reads the flops of flopOrder a few at a time with
 * `load(spotId, flop)` (a promise of the solved flop) until there are enough to pick from.
 * `onProgress(read, of)` after each few. Resolves to the set (pickSet), which has fewer than
 * PER_DAY only when the library is small.
 */
export async function buildSet(spots, seed, load, { onProgress, rules = RULES, n = PER_DAY } = {}) {
  const order = flopOrder(spots, seed);
  const found = [];
  for (let i = 0; i < order.length; i += BATCH) {
    const batch = order.slice(i, i + BATCH);
    const sols = await Promise.all(batch.map(({ spot, flop }) => load(spot.id, flop).catch(() => null)));
    sols.forEach((sol, j) => {
      if (sol) found.push(...findPuzzles(sol, batch[j].spot.id, rules));
    });
    onProgress?.(Math.min(order.length, i + BATCH), order.length);
    if (found.length >= ENOUGH && pickSet(found, n).length >= n) break;
  }
  return pickSet(found, n).map(({ score: _s, ...p }) => p);
}

/** "weak pairs", "top pair with a good kicker": a hand type in the plural, for sentences. */
export function typeWords(cat) {
  return CATEGORY[cat]?.short || cat;
}
