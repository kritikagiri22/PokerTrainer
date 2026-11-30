// Flops up to suits: the canonical form the library stores each flop under, renaming suits
// between a flop as you typed it and its canonical form, and the closest solved flop to one
// that isn't solved. Must match scripts/flops.py.

import { RANKS, splitCards } from "./cards.js";

const SUITS = "shdc";
const PERMS = (() => {
  const out = [];
  const rec = (rest, acc) => {
    if (!rest.length) return out.push(acc);
    for (let i = 0; i < rest.length; i++) rec(rest.slice(0, i) + rest.slice(i + 1), acc + rest[i]);
  };
  rec(SUITS, "");
  return out;
})();

const cardKey = (c) => RANKS.indexOf(c[0]) * 4 + SUITS.indexOf(c[1]);

/** "kh8D3c" -> ["Kh", "8d", "3c"], or null if it isn't three different cards. */
export function parseFlop(text) {
  const clean = String(text || "").replace(/[\s,]/g, "");
  if (clean.length !== 6) return null;
  const cards = splitCards(clean).map((c) => c[0].toUpperCase() + c[1].toLowerCase());
  if (cards.some((c) => !RANKS.includes(c[0]) || !SUITS.includes(c[1]))) return null;
  if (new Set(cards).size !== 3) return null;
  return cards;
}

/**
 * The canonical form of a flop, and the suit renaming to it: {canon: "Ks8h3d", map: {h: "s", ...}}.
 * Cards sorted by rank (aces first), ties by suit in the order s, h, d, c; of the 24 ways to
 * rename the suits, the one that reads first in that order.
 */
export function canonicalFlop(flop) {
  const cards = Array.isArray(flop) ? flop : parseFlop(flop);
  if (!cards) throw new Error(`Not a flop: ${flop}`);
  let best = null;
  for (const perm of PERMS) {
    const map = {};
    for (let i = 0; i < 4; i++) map[SUITS[i]] = perm[i];
    const mapped = cards.map((c) => c[0] + map[c[1]]).sort((a, b) => cardKey(a) - cardKey(b));
    const key = mapped.map(cardKey);
    if (!best || key[0] < best.key[0] || (key[0] === best.key[0] && (key[1] < best.key[1] || (key[1] === best.key[1] && key[2] < best.key[2])))) {
      best = { key, canon: mapped.join(""), map };
    }
  }
  return { canon: best.canon, map: best.map };
}

/** Renames the suits of a card string ("AhKd", a board, a combo) with a {from: to} map. */
export function renameSuits(str, map) {
  let out = "";
  for (let i = 0; i + 1 < str.length; i += 2) out += str[i] + (map[str[i + 1]] || str[i + 1]);
  return out;
}

export function invertMap(map) {
  const inv = {};
  for (const [k, v] of Object.entries(map)) inv[v] = k;
  return inv;
}

/** A combo written with the higher card first, as the solver writes them ("AsKh", "Td9d"). */
export function orderCombo(combo) {
  const a = combo.slice(0, 2);
  const b = combo.slice(2, 4);
  const id = (c) => "23456789TJQKA".indexOf(c[0]) * 4 + "cdhs".indexOf(c[1]);
  return id(a) >= id(b) ? a + b : b + a;
}

/** The texture features scripts/flops.py compares flops by. */
export function flopFeatures(flop) {
  const cards = splitCards(flop);
  const ranks = cards.map((c) => 14 - RANKS.indexOf(c[0])).sort((a, b) => b - a);
  const distinct = [...new Set(ranks)];
  const pairing = distinct.length === 1 ? "trips" : distinct.length === 2 ? (ranks[0] === ranks[1] ? "top" : "bottom") : "none";
  const nSuits = new Set(cards.map((c) => c[1])).size;
  const byRank = cards.slice().sort((a, b) => cardKey(a) - cardKey(b));
  let suited = -1;
  if (nSuits === 2) {
    [[0, 1], [0, 2], [1, 2]].forEach(([i, j], k) => {
      if (byRank[i][1] === byRank[j][1]) suited = k;
    });
  }
  let windows = 0;
  for (let low = 1; low <= 10; low++) {
    if (distinct.every((r) => (r >= low && r < low + 5) || (r === 14 && low === 1))) windows++;
  }
  const value = (r) => r + Math.max(0, r - 9) * 0.5;
  return [value(ranks[0]), value(ranks[1]), value(ranks[2]), pairing, nSuits, suited, windows];
}

// Keyed by the two pairings in alphabetical order.
const PAIRING_GAP = {
  "none|top": 7, "bottom|none": 6, "bottom|top": 4, "none|trips": 12, "top|trips": 6, "bottom|trips": 6,
};

/** How differently two flops (as flopFeatures) play; 0 is the same flop. */
export function flopDistance(a, b) {
  const [ha, ma, la, pa, sa, ta, wa] = a;
  const [hb, mb, lb, pb, sb, tb, wb] = b;
  let d = 1.6 * Math.abs(ha - hb) + 0.9 * Math.abs(ma - mb) + 0.6 * Math.abs(la - lb);
  if (pa !== pb) d += PAIRING_GAP[[pa, pb].sort().join("|")];
  if (sa !== sb) d += sa === 1 || sb === 1 ? 9 : 3.5;
  else if (sa === 2 && ta !== tb) d += 1.5;
  d += 0.8 * Math.abs(wa - wb);
  return d;
}

/** The closest flop to `canon` among `solved` (canonical flops), ties to the first in text order. */
export function nearestFlop(canon, solved) {
  const f = flopFeatures(canon);
  let best = null;
  for (const g of solved) {
    const d = flopDistance(f, flopFeatures(g));
    if (!best || d < best.d - 1e-12 || (Math.abs(d - best.d) <= 1e-12 && g < best.flop)) best = { flop: g, d };
  }
  return best && best.flop;
}

/**
 * How much of all flops each solved flop stands for: every flop counts toward its closest
 * solved flop, by how many of the 22,100 flops it is. `all` is [[canon, count], ...] from the
 * library's index. Returns Map(flop -> share), shares summing to 1.
 */
export function flopShares(solved, all) {
  const feats = solved.map((s) => [s, flopFeatures(s)]);
  const out = new Map(solved.map((s) => [s, 0]));
  let total = 0;
  for (const [flop, count] of all) {
    const f = flopFeatures(flop);
    let best = null;
    for (const [s, g] of feats) {
      const d = flopDistance(f, g);
      if (!best || d < best.d - 1e-12 || (Math.abs(d - best.d) <= 1e-12 && s < best.flop)) best = { flop: s, d };
    }
    if (best) {
      out.set(best.flop, out.get(best.flop) + count);
      total += count;
    }
  }
  for (const [k, v] of out) out.set(k, total ? v / total : 0);
  return out;
}

/** A flop's cards in the usual order: by rank, aces first, ties by suit in the order s, h, d, c. */
export function sortFlop(flop) {
  return splitCards(flop).sort((a, b) => cardKey(a) - cardKey(b)).join("");
}

/** The same flop with its suits shuffled: it plays the same, and looks like any other deal. */
export function shuffleSuits(flop, random = Math.random) {
  const suits = SUITS.split("");
  for (let i = suits.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [suits[i], suits[j]] = [suits[j], suits[i]];
  }
  const map = {};
  for (let i = 0; i < 4; i++) map[SUITS[i]] = suits[i];
  return sortFlop(renameSuits(flop, map));
}
