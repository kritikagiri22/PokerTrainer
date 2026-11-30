// Table-side cheat sheets: a preflop chart cut down to one action per hand (the one the solver
// takes most), for every open, every answer to an open and every answer to a 3-bet, with the
// ranges written the short way ("22+, A2s+, KTo+"). Against a player type the ranges are moved
// by rules of thumb (below): those aren't solved, and the sheet says what they cost if the
// player turns out to play like the solver.

import * as pf from "./pfpack.js";
import { PROFILES } from "./profiles.js";
import { RANKS } from "./cards.js";

export const STORE = "pokertrainer.sheets.v1";

/**
 * Preflop rules of thumb per player type. The player type is the opponent in each spot: the
 * blinds when you open, the opener when you face an open, the 3-bettor when you face a 3-bet.
 *   open      {mult, seats}: open this many times the combos from those seats (others as charted)
 *   vsOpen    {raise, call}: 3-bet and call this many times the combos; 3-bets are value only
 *   vs3bet    {raise, call}: 4-bet and call this many times the combos; 4-bets are value only
 * Turn and river types play preflop like the solver.
 */
export const PREFLOP = {
  station: {
    open: { mult: 1, seats: [] },
    vsOpen: { raise: 1.15, call: 1 },
    vs3bet: { raise: 0.8, call: 0.7 },
    why: [
      "Calls too much and rarely raises: 3-bet for value only, a little wider, since worse hands call.",
      "Their 3-bets are rare and strong: continue with less.",
    ],
  },
  nit: {
    open: { mult: 1.35, seats: [2, 3, 4] },
    vsOpen: { raise: 0.8, call: 0.75 },
    vs3bet: { raise: 0.7, call: 0.6 },
    why: [
      "Folds too much: steal more from the CO, BTN and SB when they're in the blinds.",
      "Their opens and 3-bets are strong: 3-bet for value only, call less and fold more to their 3-bets.",
    ],
  },
  maniac: {
    open: { mult: 0.9, seats: [0, 1, 2, 3, 4] },
    vsOpen: { raise: 1.5, call: 1.2 },
    vs3bet: { raise: 1.5, call: 1.3 },
    why: [
      "Raises far too often, with weak hands: 3-bet and 4-bet for value wider, call wider, and drop the bluffs.",
      "Open a little tighter: they 3-bet a lot, and you want hands that can call or 4-bet.",
    ],
  },
};

/** After the flop, in words: what the player type gets wrong and how to punish it. */
export const POSTFLOP = {
  station: [
    "Bet your value thinner and bigger: they call with worse.",
    "Cut your bluffs, most of all on the turn and river.",
    "Their rare raises are strong: fold one pair to them.",
  ],
  nit: [
    "C-bet and barrel more, small: they fold too much.",
    "Fold your bluff-catchers to their bets and raises: they're value.",
    "Value bet only your good hands: they don't pay off thin.",
  ],
  maniac: [
    "Check more of your strong hands to them and let them bet.",
    "Call down lighter: most of their bets are bluffs.",
    "Raise for value, not as a bluff, and don't bluff into them.",
  ],
  turnfolder: [
    "C-bet the flop for value; they call it too much.",
    "Keep barrelling the turn and river with your bluffs: they fold there too much.",
  ],
  riverhonest: [
    "Play the flop and turn as usual.",
    "Fold your bluff-catchers to their river bets and raises: they're almost always value.",
  ],
};

export const TYPES = [
  { id: "gto", name: "The solver (GTO)", blurb: "Plays like the chart. Every sheet starts here." },
  ...PROFILES.map((p) => ({ id: p.id, name: p.name, blurb: p.blurb })),
];

// ---- Short range notation -------------------------------------------------------------------


/**
 * A set of hand classes the short way: "QQ+, 99-66, A2s+, KTs+, Q9s, AJo+". `set` is anything
 * with has(cls).
 */
export function shortRange(set) {
  const parts = [];
  // Pairs, from the top: runs of consecutive pairs.
  const pairs = [...RANKS].map((r) => set.has(r + r));
  for (let i = 0; i < 13; i++) {
    if (!pairs[i]) continue;
    let j = i;
    while (j + 1 < 13 && pairs[j + 1]) j++;
    const hi = RANKS[i] + RANKS[i];
    const lo = RANKS[j] + RANKS[j];
    parts.push(i === 0 && j > 0 ? `${lo}+` : i === j ? hi : `${hi}-${lo}`);
    i = j;
  }
  for (const kind of ["s", "o"]) {
    for (let h = 0; h < 12; h++) {
      const kick = [];
      for (let k = h + 1; k < 13; k++) kick.push(set.has(RANKS[h] + RANKS[k] + kind));
      for (let a = 0; a < kick.length; a++) {
        if (!kick[a]) continue;
        let b = a;
        while (b + 1 < kick.length && kick[b + 1]) b++;
        const top = RANKS[h] + RANKS[h + 1 + a] + kind;
        const bottom = RANKS[h] + RANKS[h + 1 + b] + kind;
        parts.push(a === 0 && b > 0 ? `${bottom}+` : a === b ? top : `${top}-${bottom}`);
        a = b;
      }
    }
  }
  return parts.join(", ");
}

// ---- Spots -----------------------------------------------------------------------------------

/**
 * The spots on a sheet: [{group: "open" | "vsOpen" | "vs3bet", seat, vs, name, history}]. `vs`
 * is the opener (vsOpen) or the 3-bettor (vs3bet). Spots the chart doesn't have are left out.
 */
export function sheetSpots(pack) {
  const out = [];
  const add = (group, name, steps, seat, vs) => {
    const history = pf.lineTo(pack, steps, seat);
    if (!history) return;
    const node = pf.walk(pack, history).node;
    if (!node || node.t || node.cut || !node.a.some(([k]) => k === "raise" || k === "allin")) return;
    out.push({ group, name, seat, vs, history });
  };
  for (let s = 0; s <= 5; s++) add("open", `${pf.SEATS[s]} first in`, [], s, null);
  for (let r = 1; r <= 5; r++) {
    for (let o = 0; o < r; o++) add("vsOpen", `${pf.SEATS[r]} vs ${pf.SEATS[o]} open`, [[o, "raise"]], r, o);
  }
  for (let o = 0; o <= 4; o++) {
    for (let r = o + 1; r <= 5; r++) add("vs3bet", `${pf.SEATS[o]} open vs ${pf.SEATS[r]} 3-bet`, [[o, "raise"], [r, "raise"]], o, r);
  }
  return out;
}

/** The action kinds a sheet uses: "raise" (an open, 3-bet or 4-bet, all-in included), "call" or "fold". */
const kindOf = (k) => (k === "allin" ? "raise" : k === "check" ? "call" : k);

/** The chart's preflop strength order: the first decision's raise EV, best first. */
export function strengthOrder(pack) {
  const root = pack.nodes[0];
  const i = root.a.findIndex(([k]) => k === "raise");
  const ev = pf.CLASSES.map((_, c) => (i >= 0 ? pf.classEvs(root, c)[i] : 0));
  return pf.CLASSES.map((_, c) => c).sort((a, b) => ev[b] - ev[a]);
}

/**
 * One spot of a sheet, simplified: every hand class that gets there takes the chart's most
 * frequent action. Returns {...spot, node, reach (the acting seat's), prob (the chance the
 * others play to here), plays: Map(class index -> "raise" | "call" | "fold"), share
 * {raise, call} of the range's combos, label of the raise ("3-bet to 10bb")}.
 */
export function simpleSpot(pack, spot) {
  const at = pf.walk(pack, spot.history);
  const node = at.node;
  const reach = at.reach[spot.seat];
  let prob = 1;
  for (let s = 0; s < 6; s++) {
    if (s === spot.seat || at.folded.has(s)) continue;
    prob *= pf.rangeCombos(at.reach[s]) / 1326;
  }
  const plays = new Map();
  for (let c = 0; c < 169; c++) {
    if (reach[c] < 0.001) continue;
    const fr = pf.classFreqs(node, c);
    const best = new Map();
    node.a.forEach(([k], i) => best.set(kindOf(k), (best.get(kindOf(k)) || 0) + fr[i]));
    plays.set(c, [...best].sort((a, b) => b[1] - a[1])[0][0]);
  }
  const raise = node.a.find(([k]) => k === "raise") || node.a.find(([k]) => k === "allin");
  const level = spot.group === "open" ? 0 : spot.group === "vsOpen" ? 1 : 2;
  const verb = ["Open", "3-bet", "4-bet"][level];
  const size = !raise ? "" : raise[0] === "allin" ? ` all-in (${+raise[1].toFixed(2)}bb)` : ` to ${+raise[1].toFixed(2)}bb`;
  return { ...spot, node, at, reach, prob, plays, share: shares(plays, reach), label: verb + size, verb };
}

function shares(plays, reach) {
  const out = { raise: 0, call: 0, fold: 0 };
  let total = 0;
  for (const [c, kind] of plays) {
    const w = pf.COMBOS[c] * reach[c];
    out[kind] += w;
    total += w;
  }
  for (const k of Object.keys(out)) out[k] /= total || 1;
  return out;
}

/** A kind's EV for a class at a node: its best action of that kind, in bb compared with folding. */
function kindEv(node, c, kind) {
  const ev = pf.classEvs(node, c);
  let best = -Infinity;
  node.a.forEach(([k], i) => {
    if (kindOf(k) === kind) best = Math.max(best, ev[i]);
  });
  return best;
}

/**
 * Moves a simplified spot by a player type's rules of thumb (PREFLOP). Raises are filled with
 * the strongest hands (value only, by the chart's strength order) and calls with the best hands
 * to call by the chart's EV; everything else folds.
 */
export function adjustSpot(s, type, order) {
  const rules = PREFLOP[type];
  if (!rules) return s;
  const combos = (kind) => [...s.plays].reduce((n, [c, k]) => n + (k === kind ? pf.COMBOS[c] * s.reach[c] : 0), 0);
  const plays = new Map();
  const fill = (kind, target, ranked) => {
    let n = 0;
    for (const c of ranked) {
      if (n >= target - 1e-9) break;
      if (plays.has(c) || !s.plays.has(c)) continue;
      if (kind === "call" && !(kindEv(s.node, c, "call") > -Infinity)) continue;
      plays.set(c, kind);
      n += pf.COMBOS[c] * s.reach[c];
    }
  };
  if (s.group === "open") {
    const mult = rules.open.seats.includes(s.seat) ? rules.open.mult : 1;
    if (mult === 1) return s;
    const byEv = [...s.plays.keys()].sort((a, b) => kindEv(s.node, b, "raise") - kindEv(s.node, a, "raise"));
    fill("raise", combos("raise") * mult, byEv);
  } else {
    const r = s.group === "vsOpen" ? rules.vsOpen : rules.vs3bet;
    fill("raise", combos("raise") * r.raise, order);
    const byCall = [...s.plays.keys()].sort((a, b) => kindEv(s.node, b, "call") - kindEv(s.node, a, "call"));
    fill("call", combos("call") * r.call, byCall);
  }
  for (const c of s.plays.keys()) if (!plays.has(c)) plays.set(c, "fold");
  return { ...s, plays, share: shares(plays, s.reach), adjusted: true };
}

/**
 * What playing `plays` instead of the full chart costs at a spot against players who play the
 * chart, in bb per hand dealt: the chance of getting there times the EV given up.
 */
export function spotCost(s, plays = s.plays) {
  let loss = 0;
  for (const [c, kind] of plays) {
    const fr = pf.classFreqs(s.node, c);
    const ev = pf.classEvs(s.node, c);
    const mix = fr.reduce((t, f, i) => t + f * ev[i], 0);
    const chosen = kind === "fold" ? 0 : kindEv(s.node, c, kind);
    loss += (pf.COMBOS[c] / 1326) * s.reach[c] * Math.max(0, mix - chosen);
  }
  return loss * s.prob;
}

/**
 * A whole sheet: {spots: [simplified, maybe adjusted], cost (bb per 100 hands against the chart,
 * over the sheet's spots), why, postflop}.
 */
export function buildSheet(pack, type = "gto") {
  const order = strengthOrder(pack);
  const spots = sheetSpots(pack).map((spot) => adjustSpot(simpleSpot(pack, spot), type, order));
  const cost = spots.reduce((t, s) => t + spotCost(s), 0) * 100;
  return { spots, cost, why: PREFLOP[type]?.why || [], postflop: POSTFLOP[type] || [] };
}

/** The classes a spot plays one way, as a Set of class names. */
export function classesOf(s, kind) {
  return new Set([...s.plays].filter(([, k]) => k === kind).map(([c]) => pf.CLASSES[c]));
}

export function loadSheetSettings(storage = globalThis.localStorage) {
  try {
    const s = JSON.parse(storage?.getItem(STORE) || "null");
    return s && typeof s === "object" ? s : {};
  } catch {
    return {};
  }
}

export function saveSheetSettings(s, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE, JSON.stringify(s));
  } catch {}
}
