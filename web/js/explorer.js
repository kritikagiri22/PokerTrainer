// Range against range on a board: each range's equity, how it's spread (the equity
// distribution), who has more of the very strong hands (nut advantage), the hand types in each
// range, and which turn or river cards help whom. Pure logic, no DOM: explorerview.js draws it.
//
// Equities are exact over every runout, with card removal: a combo is weighted by how often it
// can happen against the other range, so a hand that blocks much of the other range counts less.

import { expandClass, splitCards } from "./cards.js";
import { scoreMasks, cardIndex } from "./handeval.js";
import { handFeatures, CATEGORIES } from "./simplify.js";
import { GROUPS } from "./coach.js";

const RANK = "23456789TJQKA";
const SUIT = "cdhs";
/** The card string of a pt-server card id (4 * rank + suit, clubs = 0). */
export const cardName = (id) => RANK[id >> 2] + SUIT[id & 3];

/**
 * The combos of a range (a Map of hand class -> weight, as parseRange gives) that don't use a
 * board card: [{combo, cls, a, b, w}].
 */
export function rangeCombos(weights, board = "") {
  const dead = new Set(splitCards(board).map(cardIndex));
  const out = [];
  for (const [cls, w] of weights) {
    if (!(w > 0)) continue;
    for (const combo of expandClass(cls)) {
      const a = cardIndex(combo.slice(0, 2));
      const b = cardIndex(combo.slice(2, 4));
      if (dead.has(a) || dead.has(b)) continue;
      out.push({ combo, cls, a, b, w: Math.min(1, w) });
    }
  }
  return out;
}

/** Every way to deal the cards still to come on a board of `board` ids: [[id, ...]]. */
export function runoutsOf(board) {
  const dead = new Uint8Array(52);
  for (const c of board) dead[c] = 1;
  const deck = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) deck.push(c);
  const n = 5 - board.length;
  if (n <= 0) return [[]];
  if (n === 1) return deck.map((c) => [c]);
  const out = [];
  for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) out.push([deck[i], deck[j]]);
  return out;
}

function lowerBound(arr, n, x) {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The other range on one runout, sorted by score, with prefix weights overall and for the combos
 * holding each card, so one hand's wins, ties and the weight it can face (without the combos it
 * blocks) take a few binary searches.
 */
class Sorted {
  constructor(size) {
    this.score = new Int32Array(size);
    this.pre = new Float64Array(size + 1);
    this.n = 0;
    this.cardScore = Array.from({ length: 52 }, () => []);
    this.cardPre = Array.from({ length: 52 }, () => [0]);
  }

  build(list, scores, valid) {
    const idx = [];
    for (let i = 0; i < list.length; i++) if (valid[i]) idx.push(i);
    idx.sort((x, y) => scores[x] - scores[y]);
    this.n = idx.length;
    for (let c = 0; c < 52; c++) {
      this.cardScore[c].length = 0;
      this.cardPre[c].length = 1;
    }
    let acc = 0;
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      const s = scores[i];
      const { a, b, w } = list[i];
      this.score[k] = s;
      acc += w;
      this.pre[k + 1] = acc;
      for (const c of [a, b]) {
        this.cardScore[c].push(s);
        const p = this.cardPre[c];
        p.push(p[p.length - 1] + w);
      }
    }
  }

  /** [weight below s, weight equal to s, all weight], leaving out combos holding card c. */
  card(c, s) {
    const sc = this.cardScore[c];
    const p = this.cardPre[c];
    const lo = lowerBound(sc, sc.length, s);
    const hi = lowerBound(sc, sc.length, s + 1);
    return [p[lo], p[hi] - p[lo], p[sc.length]];
  }
}

/** Rank masks per suit of a list of card ids. */
function masks(ids) {
  const m = [0, 0, 0, 0];
  for (const id of ids) m[id & 3] |= 1 << (id >> 2);
  return m;
}

/**
 * Equity of each combo of A against B and of B against A on a board, over the runouts given
 * (every runout by default). A and B are rangeCombos lists, `board` card ids. Returns
 *   {a: {num, den}, b: {num, den}, byRunout: [{cards, num, den}]}
 * where num[i] is combo i's weighted wins (ties count half) and den[i] the weight it faced, and
 * byRunout has range A's totals on each runout (for the cards to come).
 */
export function rangeVsRange(A, B, board, runouts = runoutsOf(board)) {
  const nA = A.length;
  const nB = B.length;
  const out = {
    a: { num: new Float64Array(nA), den: new Float64Array(nA) },
    b: { num: new Float64Array(nB), den: new Float64Array(nB) },
    byRunout: [],
  };
  // The same combo in both ranges, which a combo can't face (it holds both of its cards).
  const key = (x) => (x.a < x.b ? x.a * 52 + x.b : x.b * 52 + x.a);
  const inB = new Map(B.map((x, i) => [key(x), i]));
  const twinA = A.map((x) => inB.get(key(x)) ?? -1);
  const twinB = new Int32Array(nB).fill(-1);
  twinA.forEach((j, i) => j >= 0 && (twinB[j] = i));

  const sA = new Int32Array(nA);
  const sB = new Int32Array(nB);
  const vA = new Uint8Array(nA);
  const vB = new Uint8Array(nB);
  const sortedA = new Sorted(nA);
  const sortedB = new Sorted(nB);
  const bm = masks(board);

  const score = (list, s, v, dead, m) => {
    for (let i = 0; i < list.length; i++) {
      const { a, b } = list[i];
      if (dead[a] || dead[b]) {
        v[i] = 0;
        continue;
      }
      v[i] = 1;
      const x = [m[0], m[1], m[2], m[3]];
      x[a & 3] |= 1 << (a >> 2);
      x[b & 3] |= 1 << (b >> 2);
      s[i] = scoreMasks(x[0], x[1], x[2], x[3]);
    }
  };

  // Wins and ties of each valid combo of `list` against `other` (sorted), with card removal.
  const against = (list, s, v, twin, other, vOther, res) => {
    let num = 0;
    let den = 0;
    for (let i = 0; i < list.length; i++) {
      if (!v[i]) continue;
      const x = list[i];
      const sc = s[i];
      const lo = lowerBound(other.score, other.n, sc);
      const hi = lowerBound(other.score, other.n, sc + 1);
      let less = other.pre[lo];
      let eq = other.pre[hi] - other.pre[lo];
      let all = other.pre[other.n];
      for (const c of [x.a, x.b]) {
        const [l, e, t] = other.card(c, sc);
        less -= l;
        eq -= e;
        all -= t;
      }
      // The same combo in the other range was taken out twice (once for each card).
      const j = twin[i];
      if (j >= 0 && vOther[j]) {
        eq += other.list[j].w;
        all += other.list[j].w;
      }
      if (all <= 1e-12) continue;
      const won = less + eq / 2;
      res.num[i] += won;
      res.den[i] += all;
      num += x.w * won;
      den += x.w * all;
    }
    return [num, den];
  };
  sortedA.list = A;
  sortedB.list = B;

  const dead = new Uint8Array(52);
  for (const r of runouts) {
    dead.fill(0);
    for (const c of board) dead[c] = 1;
    const m = [...bm];
    for (const c of r) {
      dead[c] = 1;
      m[c & 3] |= 1 << (c >> 2);
    }
    score(A, sA, vA, dead, m);
    score(B, sB, vB, dead, m);
    sortedB.build(B, sB, vB);
    sortedA.build(A, sA, vA);
    const [num, den] = against(A, sA, vA, twinA, sortedB, vB, out.a);
    against(B, sB, vB, twinB, sortedA, vA, out.b);
    out.byRunout.push({ cards: r, num, den });
  }
  return out;
}

/** A small seeded random number generator (xorshift), so samples come out the same each time. */
export function rng(seed = 1) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 4294967296;
  };
}

/** `count` random runouts of a board (card ids), without repeats when there are few. */
export function sampleRunouts(board, count, random = rng(7)) {
  const all = runoutsOf(board);
  if (all.length <= count) return all;
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(random() * (all.length - i));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, count);
}

/** The equity buckets of the distribution, strongest first. The top one is the nut advantage. */
export const BUCKETS = [
  { id: "nuts", name: "80% or more", min: 0.8 },
  { id: "strong", name: "60 to 80%", min: 0.6 },
  { id: "middle", name: "40 to 60%", min: 0.4 },
  { id: "weak", name: "20 to 40%", min: 0.2 },
  { id: "trash", name: "Under 20%", min: -1 },
];

/**
 * One side's results: each combo's equity and weight (how often it's dealt against the other
 * range), the range's equity, the buckets, hand types and equity by hand class.
 */
function side(list, res, board) {
  const hands = [];
  let num = 0;
  let den = 0;
  for (let i = 0; i < list.length; i++) {
    const d = res.den[i];
    if (!(d > 0)) continue;
    const x = list[i];
    const eq = res.num[i] / d;
    const w = x.w * d;
    hands.push({ combo: x.combo, cls: x.cls, eq, w });
    num += x.w * res.num[i];
    den += w;
  }
  const total = hands.reduce((t, h) => t + h.w, 0) || 1;
  for (const h of hands) h.share = h.w / total;
  hands.sort((x, y) => y.eq - x.eq);

  const buckets = Object.fromEntries(BUCKETS.map((b) => [b.id, 0]));
  for (const h of hands) buckets[BUCKETS.find((b) => h.eq >= b.min).id] += h.share;

  const boardStr = board.map(cardName).join("");
  const cats = Object.fromEntries(CATEGORIES.map((c) => [c.id, { share: 0, eqw: 0 }]));
  for (const h of hands) {
    const c = cats[handFeatures(h.combo, boardStr).cat];
    c.share += h.share;
    c.eqw += h.share * h.eq;
  }
  for (const c of Object.values(cats)) c.eq = c.share > 0 ? c.eqw / c.share : null;
  const groups = Object.fromEntries(GROUPS.map((g) => [g.id, g.cats.reduce((t, c) => t + cats[c].share, 0)]));

  const classes = new Map();
  for (const h of hands) {
    const c = classes.get(h.cls) || { w: 0, eqw: 0, combos: 0 };
    c.w += h.w;
    c.eqw += h.w * h.eq;
    c.combos++;
    classes.set(h.cls, c);
  }
  for (const c of classes.values()) c.eq = c.eqw / c.w;

  return { equity: den > 0 ? num / den : null, hands, buckets, cats, groups, classes, combos: list.reduce((t, x) => t + x.w, 0) };
}

/**
 * The equity distribution: equity at each share of the range, best hands first, as up to
 * `points` [x, y] pairs (x and y from 0 to 1).
 */
export function distribution(hands, points = 101) {
  if (!hands.length) return [];
  const out = [];
  let acc = 0;
  let k = 0;
  for (let p = 0; p < points; p++) {
    const x = p / (points - 1);
    while (k < hands.length - 1 && acc + hands[k].share < x - 1e-9) acc += hands[k++].share;
    out.push([x, hands[k].eq]);
  }
  return out;
}

/**
 * Range A against range B on a board: everything the Explorer shows.
 *   A, B: Maps of hand class -> weight. board: a string like "Ks7d2c" (3 to 5 cards).
 * Returns {board, a, b, next} where a and b are side() results and `next` (for a flop or turn) is
 * A's equity on each card that can come next: [{card, eq, change}], in deck order.
 */
export function explore(A, B, board, { runouts } = {}) {
  const ids = splitCards(board).map(cardIndex);
  if (ids.length < 3 || ids.length > 5 || new Set(ids).size !== ids.length || ids.some((x) => !(x >= 0))) throw new Error("A board is 3 to 5 different cards, like Ks7d2c.");
  const la = rangeCombos(A, board);
  const lb = rangeCombos(B, board);
  if (!la.length || !lb.length) throw new Error(`${la.length ? "The second" : "The first"} range has no hands on this board.`);
  const res = rangeVsRange(la, lb, ids, runouts);
  const a = side(la, res.a, ids);
  const b = side(lb, res.b, ids);
  if (a.equity === null || b.equity === null) throw new Error("The ranges block each other completely on this board.");
  let next = null;
  if (ids.length < 5 && !runouts) {
    const by = new Map();
    for (const r of res.byRunout) {
      for (const c of r.cards) {
        const t = by.get(c) || { num: 0, den: 0 };
        t.num += r.num;
        t.den += r.den;
        by.set(c, t);
      }
    }
    next = [...by].filter(([, t]) => t.den > 0).map(([card, t]) => ({ card: cardName(card), id: card, eq: t.num / t.den, change: t.num / t.den - a.equity }))
      .sort((x, y) => y.id - x.id);
  }
  return { board: ids.map(cardName).join(""), a, b, next };
}

// ---- Many flops: which textures favor whom --------------------------------------------------

/** Every flop, as [ids], once (22,100 of them). */
function allFlops() {
  const out = [];
  for (let i = 0; i < 52; i++) for (let j = i + 1; j < 52; j++) for (let k = j + 1; k < 52; k++) out.push([k, j, i]);
  return out;
}

/**
 * Range A against range B over a sample of flops, each with a sample of runouts: A's equity and
 * both ranges' share of two pair or better and of top pair or better, by flop texture.
 * `group(flopString)` names a flop's group. Calls onProgress(done, total) between flops and yields
 * to the page so it stays responsive. Returns [{id, flops, share, eq, a: {nuts, top}, b: {...}}].
 */
export async function textureSurvey(A, B, group, { flops = 120, runouts = 40, seed = 11, onProgress } = {}) {
  const random = rng(seed);
  const pool = allFlops();
  const picked = [];
  for (let i = 0; i < flops; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
    picked.push(pool[i]);
  }
  const rows = new Map();
  for (let f = 0; f < picked.length; f++) {
    const ids = picked[f];
    const board = ids.map(cardName).join("");
    const la = rangeCombos(A, board);
    const lb = rangeCombos(B, board);
    if (la.length && lb.length) {
      const res = rangeVsRange(la, lb, ids, sampleRunouts(ids, runouts, random));
      const num = res.byRunout.reduce((t, r) => t + r.num, 0);
      const den = res.byRunout.reduce((t, r) => t + r.den, 0);
      if (den > 0) {
        const id = group(board);
        const row = rows.get(id) || { id, flops: 0, num: 0, den: 0, a: { nuts: 0, top: 0 }, b: { nuts: 0, top: 0 }, examples: [] };
        row.flops++;
        row.num += num / den;
        if (row.examples.length < 3) row.examples.push(board);
        for (const [list, s] of [[la, row.a], [lb, row.b]]) {
          let t = 0;
          let nuts = 0;
          let top = 0;
          for (const x of list) {
            const cat = handFeatures(x.combo, board).cat;
            t += x.w;
            if (cat === "strong") nuts += x.w;
            if (cat === "strong" || cat === "overpair" || cat === "tpgk" || cat === "tpwk") top += x.w;
          }
          s.nuts += nuts / t;
          s.top += top / t;
        }
        rows.set(id, row);
      }
    }
    if (onProgress) onProgress(f + 1, picked.length);
    if (f % 4 === 3) await new Promise((r) => setTimeout(r, 0));
  }
  const total = [...rows.values()].reduce((t, r) => t + r.flops, 0) || 1;
  return [...rows.values()].map((r) => ({
    id: r.id, flops: r.flops, share: r.flops / total, eq: r.num / r.flops, examples: r.examples,
    a: { nuts: r.a.nuts / r.flops, top: r.a.top / r.flops }, b: { nuts: r.b.nuts / r.flops, top: r.b.top / r.flops },
  }));
}

/** The class's combos weight for a grid: how many combos of a class are in a range on a board. */
export function classWeight(weights, cls, board = "") {
  const w = weights.get(cls) || 0;
  if (!w) return 0;
  const dead = new Set(splitCards(board));
  return w * expandClass(cls).filter((c) => !dead.has(c.slice(0, 2)) && !dead.has(c.slice(2))).length;
}
