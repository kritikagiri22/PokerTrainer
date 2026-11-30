// Aggregate reports: one decision of a spot over all 1,755 flops (every one of the 22,100 flops
// up to suits), grouped by texture: how often each action is taken, how big the bets are, and
// with what equity, on A-high flops against low ones, monotone against rainbow, and so on.
//
// Every flop is played with the strategy of its closest solved flop (flops.js nearestFlop), and
// counts by how many of the 22,100 flops it is. No DOM here: reports.js draws it.

import { RANKS, splitCards } from "./cards.js";
import { flopFeatures, flopDistance } from "./flops.js";

const AGGRESSIVE = new Set(["bet", "raise", "allin"]);

/** The rank of the flop's highest card, for grouping: A, K, Q, J, T, 9 to 7, 6 or lower. */
function highGroup(flop) {
  const high = Math.min(...splitCards(flop).map((c) => RANKS.indexOf(c[0])));
  if (high <= 4) return `${RANKS[high]}-high`;
  return high <= 7 ? "9- to 7-high" : "6-high or lower";
}

function suitGroup(flop) {
  const n = new Set(splitCards(flop).map((c) => c[1])).size;
  return n === 1 ? "Monotone" : n === 2 ? "Two-tone" : "Rainbow";
}

function pairGroup(flop) {
  const n = new Set(splitCards(flop).map((c) => c[0])).size;
  return n === 1 ? "Trips" : n === 2 ? "Paired" : "Unpaired";
}

/** How many straights the board allows: none, some (one or two 5-card windows) or many. */
function straightGroup(flop) {
  const f = flopFeatures(flop);
  if (f[3] !== "none") return "Paired or trips";
  const windows = f[6];
  return windows === 0 ? "No straight possible" : windows <= 2 ? "One or two straights" : "Three or more straights";
}

/** Dry to wet, the way players talk about boards: suits and connectedness together. */
function wetGroup(flop) {
  const f = flopFeatures(flop);
  const suits = f[4];
  const windows = f[6];
  const paired = f[3] !== "none";
  if (suits === 1) return "Monotone";
  if (paired) return suits === 2 ? "Paired, two-tone" : "Paired, rainbow";
  if (suits === 2 && windows >= 2) return "Wet (two-tone and connected)";
  if (suits === 2 || windows >= 2) return "Middling (two-tone or connected)";
  return "Dry (rainbow, disconnected)";
}

/**
 * The ways to group flops: {id, name, of(flop) => group, order}. `order` lists the groups in the
 * order to show them.
 */
export const GROUPINGS = [
  { id: "high", name: "High card", of: highGroup, order: ["A-high", "K-high", "Q-high", "J-high", "T-high", "9- to 7-high", "6-high or lower"] },
  {
    id: "wet", name: "Dry to wet", of: wetGroup,
    order: ["Dry (rainbow, disconnected)", "Middling (two-tone or connected)", "Wet (two-tone and connected)", "Paired, rainbow", "Paired, two-tone", "Monotone"],
    short: { "Dry (rainbow, disconnected)": "Dry", "Middling (two-tone or connected)": "Middling", "Wet (two-tone and connected)": "Wet" },
  },
  { id: "suits", name: "Suits", of: suitGroup, order: ["Rainbow", "Two-tone", "Monotone"] },
  { id: "pairs", name: "Pairs", of: pairGroup, order: ["Unpaired", "Paired", "Trips"] },
  {
    id: "straights", name: "Straights", of: straightGroup, order: ["No straight possible", "One or two straights", "Three or more straights", "Paired or trips"],
    short: { "No straight possible": "No straights", "One or two straights": "1 or 2 straights", "Three or more straights": "3+ straights" },
  },
];

/** A group's name, short enough for a column header. */
export const shortGroup = (grouping, name) => grouping.short?.[name] || name;

export const groupingById = (id) => GROUPINGS.find((g) => g.id === id) || GROUPINGS[0];

/**
 * Every flop of `all` ([[canon, count], ...] from the library's index) with the solved flop that
 * stands for it: [{flop, count, solved}]. Solved flops stand for themselves.
 */
export function assignFlops(all, solved) {
  const feats = solved.map((s) => [s, flopFeatures(s)]);
  const set = new Set(solved);
  return all.map(([flop, count]) => {
    if (set.has(flop)) return { flop, count, solved: flop };
    const f = flopFeatures(flop);
    let best = null;
    for (const [s, g] of feats) {
      const d = flopDistance(f, g);
      if (!best || d < best.d - 1e-12 || (Math.abs(d - best.d) <= 1e-12 && s < best.flop)) best = { flop: s, d };
    }
    return { flop, count, solved: best?.flop ?? null };
  });
}

/**
 * The share of all actions that bet or raise, and the average size of the bets (not raises or
 * all-ins) in % of the pot, or null when there are none.
 */
export function betting(actions, freq) {
  let total = 0;
  let size = 0;
  let sized = 0;
  actions.forEach((a, i) => {
    if (!AGGRESSIVE.has(a.type)) return;
    total += freq[i] || 0;
    if (a.type === "bet" && a.pct != null) {
      size += (freq[i] || 0) * a.pct;
      sized += freq[i] || 0;
    }
  });
  return { total, size: sized > 1e-9 ? size / sized : null };
}

/**
 * One decision (`key`, a path in the reports) over every flop in `assigned`, grouped. Returns
 * {actions, player, groups: [{group, share, flops, solved, freq, bets, size, equity, ev}], all},
 * shares of all flops; groups with no flop are left out. `reports` is a spot's reports.json flops.
 */
export function aggregate(assigned, reports, key, grouping) {
  let actions = null;
  let player = null;
  const map = new Map();
  const add = (name, w, node, solved) => {
    let g = map.get(name);
    if (!g) {
      g = { group: name, weight: 0, flops: 0, solved: new Set(), freq: new Array(actions.length).fill(0), equity: 0, eqw: 0, ev: 0 };
      map.set(name, g);
    }
    g.weight += w;
    g.flops += 1;
    g.solved.add(solved);
    node.freq.forEach((f, i) => (g.freq[i] += w * f));
    if (node.equity) {
      g.equity += w * node.equity[0];
      g.ev += w * node.ev_bb[node.player === "oop" ? 0 : 1];
      g.eqw += w;
    }
  };
  let total = 0;
  for (const { flop, count, solved } of assigned) {
    const node = solved && reports[solved]?.nodes?.[key];
    if (!node) continue;
    if (!actions) {
      actions = node.actions;
      player = node.player;
    }
    if (node.actions.length !== actions.length) continue;
    total += count;
    add(grouping.of(flop), count, node, solved);
    add("All flops", count, node, solved);
  }
  if (!actions) return null;
  const finish = (g) => {
    const freq = g.freq.map((x) => x / g.weight);
    const b = betting(actions, freq);
    return {
      group: g.group, share: total ? g.weight / total : 0, flops: g.flops, solved: g.solved.size, freq,
      bets: b.total, size: b.size, equity: g.eqw ? g.equity / g.eqw : null, ev: g.eqw ? g.ev / g.eqw : null,
    };
  };
  const all = map.get("All flops");
  map.delete("All flops");
  const rank = (name) => {
    const i = grouping.order.indexOf(name);
    return i < 0 ? 99 : i;
  };
  const groups = [...map.values()].map(finish).sort((a, b) => rank(a.group) - rank(b.group));
  return { actions, player, groups, all: finish(all) };
}

/**
 * The c-bet decision of a spot: the preflop raiser's first decision on the flop, which is the
 * first decision of the hand when they're out of position and the one after a check when they're
 * in position. Null when the spot has no preflop raiser.
 */
export function cbetKey(spot) {
  const aggressor = spot.aggressor;
  if (!aggressor) return null;
  return aggressor === spot.oop ? "" : "Check";
}

/** The c-bet decision's numbers by group for each spot: [{spot, result}] (result as aggregate). */
export function cbetTable(spots, reportsBySpot, all, grouping) {
  const out = [];
  for (const spot of spots) {
    const reports = reportsBySpot.get(spot.id);
    const key = cbetKey(spot);
    if (!reports || key === null) continue;
    const solved = spot.flops.map((f) => f.flop).filter((f) => reports[f]);
    if (!solved.length) continue;
    const result = aggregate(assignFlops(all, solved), reports, key, grouping);
    if (result) out.push({ spot, result });
  }
  return out;
}
