// The stack depth guide: how one spot changes from 40bb to 260bb deep, side by side, from the
// solution library. It reads whatever depths the library has (the hosted library is solved in
// runs, so some depths fill in later) and says which ones aren't solved yet. Every depth is
// compared on the flops solved at all of them, each standing in for the flops closest to it
// (aggregate.js), so a difference between depths isn't a difference between flops. No DOM here:
// depthview.js draws the tab.

import { assignFlops, aggregate, cbetKey, GROUPINGS } from "./aggregate.js";
import { COMBOS, CLASS_INDEX, chartChecks } from "./pfpack.js";

/** The depths the library is built for, in big blinds. */
export const DEPTHS = [40, 60, 80, 100, 150, 200, 260];
const POT_NAMES = { srp: "single-raised pot", "3bp": "3-bet pot", "4bp": "4-bet pot" };
const AGGRESSIVE = new Set(["bet", "raise", "allin"]);

export const familyOf = (s) => s.family ?? s.id.replace(/_\d+bb$/, "");
// The first library (spots without a depth in their id) is all 100bb deep.
export const depthOf = (s) => s.depth_bb ?? (+(/_(\d+)bb$/.exec(s.id)?.[1] || 100));
const plainSpot = (s) => !(s.rake?.rate > 0) && !/_(straddle|ante)/.test(s.id) && familyOf(s).split("_").length === 4;

/**
 * Every spot family in the library with its depths:
 * [{family, name, pot, aggressor, caller, oop, ip, depths: [{depth, spot | null, flops}], solved}],
 * the families with the most solved depths first. `depths` has every depth of DEPTHS (a null spot
 * is one the library doesn't have) and any other depth a spot has.
 */
export function families(index) {
  const by = new Map();
  for (const s of index?.spots || []) {
    if (!plainSpot(s)) continue;
    const f = familyOf(s);
    const [agg, , caller, pot] = f.split("_");
    const x = by.get(f) || by.set(f, {
      family: f, pot, aggressor: agg.toUpperCase(), caller: caller.toUpperCase(),
      name: `${agg.toUpperCase()} vs ${caller.toUpperCase()}, ${POT_NAMES[pot] || pot}`, oop: s.oop, ip: s.ip, spots: [], share: 0,
    }).get(f);
    x.spots.push(s);
    x.share = Math.max(x.share, s.share || 0);
  }
  const out = [];
  for (const x of by.values()) {
    const have = new Map(x.spots.map((s) => [depthOf(s), s]));
    const all = [...new Set([...DEPTHS, ...have.keys()])].sort((a, b) => a - b);
    x.depths = all.map((d) => ({ depth: d, spot: have.get(d) || null, flops: have.get(d)?.flops?.length || 0 }));
    x.solved = x.depths.filter((d) => d.flops > 0).length;
    delete x.spots;
    out.push(x);
  }
  const potRank = { srp: 0, "3bp": 1, "4bp": 2 };
  return out.sort((a, b) => b.solved - a.solved || potRank[a.pot] - potRank[b.pot] || b.share - a.share || a.family.localeCompare(b.family));
}

/** Combos in a range string ("AA,AKs:0.5,KQo"); single combos ("AhKd:0.05") count once. */
export function rangeCombos(text) {
  let total = 0;
  for (const part of String(text || "").split(",")) {
    const [hand, w] = part.trim().split(":");
    if (!hand) continue;
    const weight = w === undefined ? 1 : +w;
    if (!(weight > 0)) continue;
    const i = CLASS_INDEX.get(hand);
    total += (i === undefined ? (hand.length === 4 ? 1 : 0) : COMBOS[i]) * weight;
  }
  return Math.round(total * 10) / 10;
}

/**
 * Which depths to compare and on which flops: the flops solved at all of them, dropping the depth
 * with the fewest solved flops until at least `min` flops are common to the rest.
 * `have`: [{depth, reports (flops obj)}]. Returns {flops, used: [depth], skipped: [depth]}.
 */
export function compareSet(have, min = 10) {
  let used = have.filter((h) => h.reports && Object.keys(h.reports).length);
  const skipped = [];
  for (;;) {
    const flops = commonFlops(used.map((h) => h.reports));
    if (flops.length >= min || used.length <= 1) return { flops: used.length ? flops : [], used: used.map((h) => h.depth), skipped };
    const fewest = used.reduce((a, b) => (Object.keys(b.reports).length < Object.keys(a.reports).length ? b : a));
    skipped.push(fewest.depth);
    used = used.filter((h) => h !== fewest);
  }
}

/** The flops solved at every one of the depths whose reports are given (`reports`: [flops obj]). */
export function commonFlops(reportsList) {
  const lists = reportsList.filter(Boolean).map((r) => new Set(Object.keys(r)));
  if (!lists.length) return [];
  return [...lists[0]].filter((f) => lists.every((l) => l.has(f))).sort();
}

const shares3 = (node) => {
  const out = [0, 0, 0];
  node.actions.forEach((a, i) => {
    const k = a.type === "fold" ? 0 : a.type === "check" || a.type === "call" ? 1 : 2;
    out[k] += node.freq[i] || 0;
  });
  return out;
};

/**
 * The c-bet and the answer to it at one depth, over `flops` (canonical flops solved at every
 * depth compared), each weighted by the share of all flops it stands for. `spot` is the library
 * spot, `reports` its reports.json flops, `all` the index's [[flop, count]].
 * {cbet, size, sizes: [{pct, share}], fold, call, raise, equity, ev: {oop, ip}, textures (aggregate()
 * of the c-bet by `grouping`), defender, aggressor}
 */
export function depthStats(spot, reports, flops, all, grouping = GROUPINGS[0]) {
  if (!reports || !flops.length) return null;
  const key = cbetKey(spot);
  if (key === null) return null;
  const assigned = assignFlops(all, flops);
  const tex = aggregate(assigned, reports, key, grouping);
  if (!tex) return null;
  const aggSide = spot.aggressor === spot.oop ? "oop" : "ip";
  // The defender's answer to the c-bet, over every c-bet size, by how often each is used.
  let w = 0;
  const ans = [0, 0, 0];
  const sizes = new Map();
  let eq = 0;
  let evO = 0;
  let evI = 0;
  let ew = 0;
  for (const { count, solved } of assigned) {
    const nodes = solved && reports[solved]?.nodes;
    const c = nodes?.[key];
    if (!c) continue;
    const root = nodes[""];
    if (root?.equity) {
      eq += count * root.equity[0];
      evO += count * root.ev_bb[0];
      evI += count * root.ev_bb[1];
      ew += count;
    }
    c.actions.forEach((a, i) => {
      if (a.type !== "bet" || !(c.freq[i] > 0)) return;
      sizes.set(a.pct, (sizes.get(a.pct) || 0) + count * c.freq[i]);
      const answer = nodes[`${key ? `${key} / ` : ""}Bet ${a.pct}%`];
      if (!answer) return;
      const s = shares3(answer);
      // Stored frequencies are rounded: scale each answer to add up to exactly one.
      const t = s[0] + s[1] + s[2];
      if (!(t > 0)) return;
      for (let k = 0; k < 3; k++) ans[k] += (count * c.freq[i] * s[k]) / t;
      w += count * c.freq[i];
    });
  }
  const sizeTotal = [...sizes.values()].reduce((t, x) => t + x, 0) || 1;
  return {
    cbet: tex.all.bets, size: tex.all.size,
    sizes: [...sizes.entries()].sort((a, b) => a[0] - b[0]).map(([pct, x]) => ({ pct, share: x / sizeTotal })),
    fold: w ? ans[0] / w : null, call: w ? ans[1] / w : null, raise: w ? ans[2] / w : null,
    equity: ew ? eq / ew : null, ev: ew ? { oop: evO / ew, ip: evI / ew } : null,
    textures: tex, aggressor: aggSide, defender: aggSide === "oop" ? "ip" : "oop",
  };
}

/** A spot's numbers that don't need a solve: SPR, pot, stack, bet sizes and range sizes. */
export function spotFacts(spot) {
  return {
    spr: spot.spr ?? (spot.pot_bb ? spot.stack_bb / spot.pot_bb : null),
    pot: spot.pot_bb, stack: spot.stack_bb, band: spot.bet_band || null,
    bets: spot.bets?.flop || null, chart: spot.chart || null,
    combos: { oop: rangeCombos(spot.ranges?.oop), ip: rangeCombos(spot.ranges?.ip) },
  };
}

/** The share of combos in a weighted list ([{w, bet}]) that bet: the c-bet of a hand group. */
export function groupBets(hands, groupOf) {
  const by = new Map();
  for (const h of hands) {
    const g = groupOf(h.combo);
    const x = by.get(g) || by.set(g, { w: 0, bet: 0 }).get(g);
    x.w += h.reach;
    x.bet += h.reach * h.bet;
  }
  return by;
}

/** The share of a node's strategy that bets or raises, for one hand: from nodeHands' strat. */
export function aggressiveShare(actions, strat) {
  return actions.reduce((t, a, i) => t + (AGGRESSIVE.has(a.type) ? strat[i] : 0), 0);
}

const pctText = (x) => `${Math.round(x * 100)}%`;

/**
 * What changes with depth, in a few sentences: the c-bet, its size, the answer to it, the
 * ranges and the textures that move most. `rows` are [{depth, facts, stats}] for the depths
 * with numbers, shallowest first; `fam` the family.
 */
export function takeaways(fam, rows) {
  const out = [];
  const withStats = rows.filter((r) => r.stats);
  if (withStats.length < 2) return out;
  const lo = withStats[0];
  const hi = withStats.at(-1);
  const mid = withStats.find((r) => r.depth === 100);
  const ref = mid && mid !== lo ? mid : hi;
  const agg = fam.aggressor;
  const def = fam.caller;
  const d = (r) => `${r.depth}bb`;
  const cb = lo.stats.cbet - ref.stats.cbet;
  if (Math.abs(cb) >= 0.04) {
    out.push(`The ${agg} c-bets ${cb > 0 ? "more" : "less"} at ${d(lo)}: ${pctText(lo.stats.cbet)} of the time against ${pctText(ref.stats.cbet)} at ${d(ref)}.`);
  } else {
    out.push(`The ${agg} c-bets about as often at every depth (${withStats.map((r) => `${pctText(r.stats.cbet)} at ${d(r)}`).join(", ")}).`);
  }
  if (lo.stats.size != null && ref.stats.size != null && Math.abs(lo.stats.size - ref.stats.size) >= 8) {
    out.push(`Its bets are ${lo.stats.size > ref.stats.size ? "bigger" : "smaller"} shallow: ${Math.round(lo.stats.size)}% of the pot on average at ${d(lo)} against ${Math.round(ref.stats.size)}% at ${d(ref)}${lo.facts.spr != null ? `, with an SPR of ${lo.facts.spr.toFixed(1)} against ${ref.facts.spr.toFixed(1)}` : ""}.`);
  }
  if (lo.stats.fold != null && ref.stats.fold != null && Math.abs(lo.stats.fold - ref.stats.fold) >= 0.04) {
    out.push(`The ${def} folds ${lo.stats.fold > ref.stats.fold ? "more" : "less"} to the c-bet at ${d(lo)} (${pctText(lo.stats.fold)} against ${pctText(ref.stats.fold)}).`);
  }
  if (lo.stats.raise != null && ref.stats.raise != null && Math.abs(lo.stats.raise - ref.stats.raise) >= 0.03) {
    const r = fam.oop === def ? "check-raises" : "raises";
    out.push(`It ${r} ${lo.stats.raise > ref.stats.raise ? "more" : "less"} shallow: ${pctText(lo.stats.raise)} at ${d(lo)} against ${pctText(ref.stats.raise)} at ${d(ref)}.`);
  }
  const combos = (r, side) => r.facts.combos[side];
  for (const side of ["oop", "ip"]) {
    const a = combos(lo, side);
    const b = combos(ref, side);
    if (a && b && Math.abs(a - b) / Math.max(a, b) >= 0.1) {
      const who = side === "oop" ? fam.oop : fam.ip;
      out.push(`The ${who} gets here with ${a > b ? "more" : "fewer"} hands at ${d(lo)}: ${Math.round(a)} combos against ${Math.round(b)} at ${d(ref)} (the preflop chart for each depth).`);
    }
  }
  // The texture that moves the most between the two.
  const tl = lo.stats.textures.groups;
  const tr = ref.stats.textures.groups;
  let best = null;
  for (const g of tl) {
    const o = tr.find((x) => x.group === g.group);
    if (!o) continue;
    const diff = g.bets - o.bets;
    if (!best || Math.abs(diff) > Math.abs(best.diff)) best = { group: g.group, diff, a: g.bets, b: o.bets };
  }
  if (best && Math.abs(best.diff) >= 0.08) {
    out.push(`The biggest change is on ${best.group} flops: the ${agg} c-bets ${pctText(best.a)} at ${d(lo)} and ${pctText(best.b)} at ${d(ref)}.`);
  }
  if (lo.stats.ev && ref.stats.ev) {
    const side = fam.aggressor === fam.oop ? "oop" : "ip";
    const shareLo = lo.stats.ev[side] / Math.max(0.01, lo.stats.ev.oop + lo.stats.ev.ip);
    const shareRef = ref.stats.ev[side] / Math.max(0.01, ref.stats.ev.oop + ref.stats.ev.ip);
    if (Math.abs(shareLo - shareRef) >= 0.03) {
      out.push(`The ${agg} keeps ${pctText(shareLo)} of the pot's value at ${d(lo)} against ${pctText(shareRef)} at ${d(ref)}: ${shareLo > shareRef ? "the lower SPR helps the preflop raiser" : "more behind helps the player in position realize their hands"}.`);
    }
  }
  return out;
}

/**
 * How each preflop chart plays the spots where the most money moves, for charts that differ by
 * depth: [{id, name, depth, raked, checks: chartChecks(pack)}], shallowest first. Charts with a
 * straddle or antes are left out.
 */
export function preflopByDepth(charts) {
  return charts
    .filter((c) => !(c.pack.config.straddle_bb > 0) && !((c.pack.config.ante_bb || 0) + (c.pack.config.bb_ante_bb || 0) > 0))
    .map((c) => ({ id: c.id, name: c.name, depth: c.pack.config.stack_bb, raked: c.pack.config.rake?.rate > 0, checks: chartChecks(c.pack) }))
    .sort((a, b) => a.depth - b.depth || a.raked - b.raked);
}
