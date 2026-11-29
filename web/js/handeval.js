// Seven-card hand evaluation, for showing who wins a drilled hand at showdown.

import { splitCards } from "./cards.js";

const RANK = "23456789TJQKA";
const NAMES = ["high card", "a pair", "two pair", "three of a kind", "a straight", "a flush", "a full house", "four of a kind", "a straight flush"];

/** [category, tiebreaks...] for five cards like ["As", "Kd", ...]; higher compares better. */
function rank5(cards) {
  const ranks = cards.map((c) => RANK.indexOf(c[0])).sort((a, b) => b - a);
  const flush = cards.every((c) => c[1] === cards[0][1]);
  const distinct = new Set(ranks).size === 5;
  let straight = -1;
  if (distinct && ranks[0] - ranks[4] === 4) straight = ranks[0];
  else if (distinct && ranks[0] === 12 && ranks[1] === 3) straight = 3; // A-2-3-4-5
  const counts = new Map();
  for (const r of ranks) counts.set(r, (counts.get(r) || 0) + 1);
  const groups = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const shape = groups.map((g) => g[1]).join("");
  const byGroup = groups.map((g) => g[0]);
  if (straight >= 0 && flush) return [8, straight];
  if (shape === "41") return [7, ...byGroup];
  if (shape === "32") return [6, ...byGroup];
  if (flush) return [5, ...ranks];
  if (straight >= 0) return [4, straight];
  if (shape === "311") return [3, ...byGroup];
  if (shape === "221") return [2, ...byGroup];
  if (shape === "2111") return [1, ...byGroup];
  return [0, ...ranks];
}

function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d) return d;
  }
  return 0;
}

/** The best five-card hand out of five to seven cards. */
export function bestHand(cards) {
  let best = null;
  const visit = (start, chosen) => {
    if (chosen.length === 5) {
      const r = rank5(chosen);
      if (!best || compare(r, best) > 0) best = r;
      return;
    }
    for (let i = start; i <= cards.length - (5 - chosen.length); i++) visit(i + 1, [...chosen, cards[i]]);
  };
  visit(0, []);
  return best;
}

/** Who wins between two hole-card pairs on a full board: 1 the first, -1 the second, 0 a split. */
export function showdown(first, second, board) {
  const b = splitCards(board);
  const r1 = bestHand([...splitCards(first), ...b]);
  const r2 = bestHand([...splitCards(second), ...b]);
  const d = compare(r1, r2);
  return { winner: Math.sign(d), names: [NAMES[r1[0]], NAMES[r2[0]]] };
}

// ---- Fast evaluation, for equities against whole ranges ----------------------------------------
//
// The same scores as solver/src/preflop/eval.rs: a hand is four 13-bit rank masks, one per suit
// (clubs, diamonds, hearts, spades), and a higher score is a better hand. Card ids are pt-server's,
// 4 * rank + suit with 2 = 0 and clubs = 0.

const SUIT_INDEX = { c: 0, d: 1, h: 2, s: 3 };

/** pt-server's card id for a card like "As". */
export const cardIndex = (c) => 4 * RANK.indexOf(c[0]) + SUIT_INDEX[c[1]];

function popcount(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

const topBit = (x) => 1 << (31 - Math.clz32(x));

function keepTop(x, n) {
  let k = popcount(x);
  while (k-- > n) x &= x - 1;
  return x;
}

/** The bit of the top card of the best straight in a rank mask (the ace plays low too), or 0. */
function straightTop(ranks) {
  const m = (ranks << 1) | ((ranks >>> 12) & 1);
  const s = m & (m >>> 1) & (m >>> 2) & (m >>> 3) & (m >>> 4);
  return s ? 1 << (31 - Math.clz32(s) + 3) : 0;
}

/** Scores 5 to 7 cards given as rank masks per suit. The category is `score >>> 26` (0 high card .. 8 straight flush). */
export function scoreMasks(c, d, h, s) {
  const ranks = c | d | h | s;
  for (const suit of [c, d, h, s]) {
    if (popcount(suit) >= 5) {
      const sf = straightTop(suit);
      return sf ? (8 << 26) | sf : (5 << 26) | keepTop(suit, 5);
    }
  }
  const m4 = c & d & h & s;
  if (m4) return (7 << 26) | (m4 << 13) | topBit(ranks & ~m4);
  const m3 = (c & d & h) | (c & d & s) | (c & h & s) | (d & h & s);
  const m2 = (c & d) | (c & h) | (c & s) | (d & h) | (d & s) | (h & s);
  if (m3) {
    const t = topBit(m3);
    const pair = m2 & ~t;
    if (pair) return (6 << 26) | (t << 13) | topBit(pair);
  }
  const st = straightTop(ranks);
  if (st) return (4 << 26) | st;
  if (m3) return (3 << 26) | (m3 << 13) | keepTop(ranks & ~m3, 2);
  if (m2) {
    if (popcount(m2) >= 2) {
      const pairs = keepTop(m2, 2);
      return (2 << 26) | (pairs << 13) | topBit(ranks & ~pairs);
    }
    return (1 << 26) | (m2 << 13) | keepTop(ranks & ~m2, 3);
  }
  return keepTop(ranks, 5);
}

/** The score of cards given as ids. */
export function scoreIds(ids) {
  const m = [0, 0, 0, 0];
  for (const id of ids) m[id & 3] |= 1 << (id >> 2);
  return scoreMasks(m[0], m[1], m[2], m[3]);
}

/** The category name of a score: "a flush", "two pair", ... */
export const scoreName = (score) => NAMES[score >>> 26];

/** Card ids of a string of cards like "AsKd" or "Ks7d2c". */
export const idsOf = (str) => splitCards(str).map(cardIndex);

/**
 * The equity of one hand against a weighted range on a board of 3 to 5 cards, over every runout,
 * with card removal: hands sharing a card with yours or the board are left out, and so are the
 * pairs of a runout and a hand that share a card. `range` is a list of [combo, weight].
 * Returns {eq, win, tie, weight}: win and tie are shares of the range (weighted), weight is the
 * range's weight left after card removal. Null when nothing is left.
 */
export function equityVsRange(combo, board, range) {
  const hero = idsOf(combo);
  const boardIds = idsOf(board);
  const dead = new Uint8Array(52);
  for (const id of [...hero, ...boardIds]) dead[id] = 1;
  const va = [];
  const vb = [];
  const vw = [];
  for (const [c, w] of range) {
    if (!(w > 0)) continue;
    const [a, b] = idsOf(c);
    if (dead[a] || dead[b]) continue;
    va.push(a);
    vb.push(b);
    vw.push(w);
  }
  if (!vw.length) return null;
  const base = [0, 0, 0, 0];
  for (const id of boardIds) base[id & 3] |= 1 << (id >> 2);
  const live = [];
  for (let id = 0; id < 52; id++) if (!dead[id]) live.push(id);
  // Runouts: none on the river, every card on the turn, every pair of cards on the flop.
  const runouts = [];
  if (boardIds.length === 5) runouts.push([]);
  else if (boardIds.length === 4) for (const r of live) runouts.push([r]);
  else for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) runouts.push([live[i], live[j]]);
  let win = 0;
  let tie = 0;
  let total = 0;
  const m = [0, 0, 0, 0];
  for (const run of runouts) {
    m[0] = base[0]; m[1] = base[1]; m[2] = base[2]; m[3] = base[3];
    for (const id of run) m[id & 3] |= 1 << (id >> 2);
    const h0 = m[0], h1 = m[1], h2 = m[2], h3 = m[3];
    m[hero[0] & 3] |= 1 << (hero[0] >> 2);
    m[hero[1] & 3] |= 1 << (hero[1] >> 2);
    const mine = scoreMasks(m[0], m[1], m[2], m[3]);
    const r0 = run[0] ?? -1;
    const r1 = run[1] ?? -1;
    for (let v = 0; v < vw.length; v++) {
      const a = va[v];
      const b = vb[v];
      if (a === r0 || a === r1 || b === r0 || b === r1) continue;
      m[0] = h0; m[1] = h1; m[2] = h2; m[3] = h3;
      m[a & 3] |= 1 << (a >> 2);
      m[b & 3] |= 1 << (b >> 2);
      const theirs = scoreMasks(m[0], m[1], m[2], m[3]);
      const w = vw[v];
      total += w;
      if (mine > theirs) win += w;
      else if (mine === theirs) tie += w;
    }
  }
  if (!total) return null;
  const weight = vw.reduce((s, w) => s + w, 0);
  return { eq: (win + tie / 2) / total, win: win / total, tie: tie / total, weight };
}
