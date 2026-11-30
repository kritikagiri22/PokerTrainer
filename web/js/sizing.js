// Sizing tells: what bet and raise sizes say about the hand behind them. Every bet, raise and
// preflop open in your imported hands is measured (bets as a share of the pot, raises as a
// multiple of the bet they raise, opens in big blinds) and, when the hand was shown down, matched
// with what the player had on that street: strong (top pair with a good kicker or better),
// medium (a weaker pair) or weak (a draw, ace high or nothing).
//
// Another player's hand counts only when their bet was called and the hand went to showdown. The
// caller sees the size but not the cards, so the called bets of one size are a fair sample of all
// the bets of that size. Flop and turn bets are seen only when the hand also reaches showdown,
// which strong hands do more often at every size; a called river bet is always shown, so the
// river is the cleanest street. Your own hands are all known, so all your bets count.
//
// A tell needs two things: sizes that go with strength more than chance explains (a rank test
// within each street), and a side you can exploit: big bets that are rarely weak, small bets that
// are rarely strong, or the reverse, each at most half as often as at the other sizes. Balanced
// play also bets bigger with stronger hands, but it keeps weak hands in its big bets.
//
// The river check compares the bluffs in heads-up river bets with the share that's balanced for
// their size, size / (1 + 2 × size): a read needs a count that luck would give less than 1% of
// the time (0.1% for a clear one), and a share of bluffs under 0.6 or over 1.5 times the balanced
// one.
//
// Pure logic, no DOM: opponentsview.js draws it.

import { handFeatures } from "./simplify.js";
import { handClass } from "./cards.js";
import { positions } from "./hands.js";
import { playerKey } from "./opponents.js";

/** Bet sizes, as a share of the pot before the bet. */
export const BUCKETS = [
  { id: "small", max: 0.4, typical: 0.33, label: "Under 40%", long: "under 40% of the pot" },
  { id: "medium", max: 0.7, typical: 0.55, label: "40–70%", long: "40 to 70% of the pot" },
  { id: "large", max: 1.1, typical: 0.9, label: "70–110%", long: "70 to 110% of the pot" },
  { id: "over", max: Infinity, typical: 1.5, label: "Over 110%", long: "over 110% of the pot" },
];

/** Raise sizes, as a multiple of the bet raised (a min-raise is 2x). */
export const RAISE_BUCKETS = [
  { id: "small", max: 2.55, label: "Up to 2.5x", long: "raises to 2.5 times the bet or less" },
  { id: "big", max: Infinity, label: "Over 2.5x", long: "raises to more than 2.5 times the bet" },
];

/** How strong a hand was on the street of the bet, from the hand types of simplify.js. */
export const GROUPS = [
  { id: "strong", name: "Strong", hint: "top pair with a good kicker or better" },
  { id: "medium", name: "Medium", hint: "a weaker pair" },
  { id: "weak", name: "Weak", hint: "a draw, ace high or nothing" },
];
const GROUP_OF = {
  strong: "strong", overpair: "strong", tpgk: "strong",
  tpwk: "medium", second: "medium", weak: "medium",
  draw: "weak", weakdraw: "weak", acehigh: "weak", air: "weak",
};

/** Preflop hands that some players open bigger (or smaller) than the rest. */
export const PREMIUM = new Set(["AA", "KK", "QQ", "JJ", "AKs", "AKo"]);

export const RULES = {
  zPossible: 2, // rank test: a possible tell
  zClear: 3, // and a clear one (stricter, since every player is tested)
  effect: 0.15, // how far from a coin flip the rank test must be (an AUC of 0.65 or more, or 0.35 or less)
  minSide: 3, // shown hands on each side of a comparison
  rarely: 0.2, // "rarely weak": this share or less
  rarelyClear: 0.3, // and for a clear read, the high end of the share's 95% interval at most this
  minRiver: 8, // heads-up river bets for the bluff check
  pPossible: 0.01, // the bluff check's chance of a result this far off by luck: a possible read
  pClear: 0.001, // and a clear one
  bluffEffect: [0.6, 1.5], // and the share of bluffs must be under 0.6 or over 1.5 times the balanced share
  openRatio: 1.2, // premium opens this much bigger (or smaller) than the seat's usual size
};

const SEATS = ["EP1", "EP2", "EP3", "UTG", "HJ", "CO", "BTN", "SB", "BB"];
const CARDS = /^([2-9TJQKA][cdhs]){2}$/;
const r3 = (x) => Math.round(x * 1000) / 1000;

// Sizes are compared after rounding (bets to 5% of the pot, raises to a quarter of the bet, opens
// to a quarter of a big blind), so bets made with the same button count as the same size.
export const betSize = (e) => Math.round(e.frac * 20) / 20;
export const raiseSize = (e) => Math.round(e.x * 4) / 4;
const openSize = (e) => Math.round(e.to * 4) / 4;

// Where a tell's description splits bigger sizes from smaller ones: the cut that splits the shown
// hands most evenly.
const BET_CUTS = [0.4, 0.55, 0.7, 0.9, 1.1].map((cut) => ({ cut, hi: `Bets of ${Math.round(cut * 100)}% of the pot or more`, lo: "Smaller bets" }));
const RAISE_CUTS = [2.75, 3.25, 3.75].map((cut) => ({ cut, hi: `Raises of more than ${cut - 0.25}x the bet`, lo: "Smaller raises" }));

/** The balanced share of bluffs in a river bet of `frac` of the pot: what makes calls break even. */
export const balancedBluffs = (frac) => frac / (1 + 2 * frac);

/** The bucket a size falls in. */
export const bucketOf = (size, buckets = BUCKETS) => buckets.find((b) => size < b.max) || buckets.at(-1);

/**
 * Every bet, raise and preflop open in a hand: [{name, hand (key), t, street, kind: "open" |
 * "bet" | "raise", pos, to (bb), pot (before the action), allin, players (in the hand), called,
 * frac (bets and raises: the size as a share of the pot; for a raise, what it adds over a call,
 * as a share of the pot after the call), x (raises: to / the bet raised), limpers and straddle
 * (opens), cards, cat and group (postflop, when the hand is known) or cls and premium (opens)}].
 * Preflop 3-bets aren't listed.
 */
export function sizingEvents(hand) {
  const seat = positions(hand).byName;
  const live = new Set(hand.players.filter((p) => p.active).map((p) => p.name));
  let pot = hand.posts.reduce((t, p) => t + p.amount, 0);
  const cur = new Map(); // each player's total on this street
  for (const p of hand.posts) {
    if (p.kind === "sb" || p.kind === "bb" || p.kind === "straddle") cur.set(p.name, Math.max(cur.get(p.name) || 0, p.amount));
    else if (p.kind === "both") cur.set(p.name, Math.max(cur.get(p.name) || 0, Math.min(1, p.amount)));
  }
  const straddle = hand.posts.some((p) => p.kind === "straddle");
  let street = 0;
  let top = Math.max(0, ...cur.values());
  let raises = 0;
  let limpers = 0;
  let last = null; // the bet or raise a call calls
  const out = [];
  for (const a of hand.actions) {
    if (a.street !== street) {
      street = a.street;
      cur.clear();
      top = 0;
      raises = 0;
      last = null;
    }
    const before = pot;
    const mine = cur.get(a.name) || 0;
    if (a.kind === "bet" || a.kind === "raise") {
      const e = { name: a.name, hand: hand.key, t: hand.t, street, pos: seat[a.name]?.pos || "?", to: r3(a.to), pot: r3(before), allin: !!a.allin, players: live.size, called: false };
      if (street === 0) {
        last = raises === 0 ? { ...e, kind: "open", limpers, straddle } : null;
        if (last) out.push(last);
      } else if (top === 0) {
        out.push((last = { ...e, kind: "bet", frac: r3(a.amount / before) }));
      } else {
        const call = top - mine;
        out.push((last = { ...e, kind: "raise", x: r3(a.to / top), frac: r3((a.to - top) / (before + call)) }));
      }
      raises++;
      top = Math.max(top, a.to);
    } else if (a.kind === "call") {
      if (street === 0 && raises === 0) limpers++;
      if (last) last.called = true;
    }
    if (a.kind === "fold") live.delete(a.name);
    pot += a.amount;
    cur.set(a.name, a.to);
  }

  // The hands: yours always; another player's when their bet was called and they showed down.
  const showdown = live.size >= 2;
  for (const e of out) {
    const own = e.name === hand.hero;
    const cards = own ? hand.cards : hand.shown?.[e.name];
    if (!cards || !CARDS.test(cards)) continue;
    if (!own && !(showdown && live.has(e.name) && (e.kind === "open" || e.called))) continue;
    e.cards = cards;
    if (e.street === 0) {
      e.cls = handClass(cards);
      e.premium = PREMIUM.has(e.cls);
    } else {
      e.cat = handFeatures(cards, hand.board.slice(0, e.street + 2).join("")).cat;
      e.group = GROUP_OF[e.cat];
    }
  }
  return out;
}

/**
 * The sizing events of every player in your hands: {hands, players: Map key -> {key, site, name,
 * events}, pool (every other player's events, the unnamed live players' too), hero (yours)}.
 */
export function collectSizing(rows) {
  const players = new Map();
  const pool = [];
  const hero = [];
  let hands = 0;
  for (const row of rows) {
    const hand = row.hand || row;
    let events;
    try {
      events = sizingEvents(hand);
    } catch {
      continue;
    }
    hands++;
    const anon = new Set(hand.anon || []); // live players you didn't name aren't one person
    for (const e of events) {
      if (e.name === hand.hero) {
        hero.push(e);
        continue;
      }
      pool.push(e);
      if (anon.has(e.name)) continue;
      const key = playerKey(hand.site, e.name);
      let p = players.get(key);
      if (!p) players.set(key, (p = { key, site: hand.site, name: e.name, events: [] }));
      p.events.push(e);
    }
  }
  return { hands, players, pool, hero };
}

// ---- Tests -----------------------------------------------------------------------------------

/**
 * Whether strong hands use bigger sizes than the rest, compared within each stratum (street and
 * heads-up or not; seat for opens): {n1 (strong), n0 (the rest), auc (the chance a strong hand's
 * size is bigger than another hand's, ties counting half), z}. A Mann-Whitney test summed over
 * the strata, with the correction for tied sizes. Null when no stratum has both kinds.
 */
export function rankTest(items) {
  const by = new Map();
  for (const it of items) {
    if (!by.has(it.stratum)) by.set(it.stratum, []);
    by.get(it.stratum).push(it);
  }
  let u = 0;
  let mean = 0;
  let variance = 0;
  let pairs = 0;
  let n1 = 0;
  let n0 = 0;
  for (const list of by.values()) {
    const a = list.filter((x) => x.strong).length;
    const b = list.length - a;
    n1 += a;
    n0 += b;
    if (!a || !b) continue;
    const sorted = [...list].sort((x, y) => x.size - y.size);
    const n = sorted.length;
    let rankSum = 0;
    let ties = 0;
    for (let i = 0; i < n; ) {
      let j = i;
      while (j < n && sorted[j].size === sorted[i].size) j++;
      const rank = (i + j + 1) / 2;
      for (let k = i; k < j; k++) if (sorted[k].strong) rankSum += rank;
      ties += (j - i) ** 3 - (j - i);
      i = j;
    }
    u += rankSum - (a * (a + 1)) / 2;
    mean += (a * b) / 2;
    variance += ((a * b) / 12) * (n + 1 - ties / (n * (n - 1)));
    pairs += a * b;
  }
  if (!pairs) return null;
  return { n1, n0, auc: u / pairs, z: variance > 0 ? (u - mean) / Math.sqrt(variance) : 0 };
}

/** "clear", "possible" or null for a rank test. */
function levelOf(test) {
  if (!test || test.n1 < RULES.minSide || test.n0 < RULES.minSide) return null;
  const z = Math.abs(test.z);
  if (Math.abs(test.auc - 0.5) < RULES.effect) return null;
  return z >= RULES.zClear ? "clear" : z >= RULES.zPossible ? "possible" : null;
}

/** Strong, medium and weak counts of the known hands in a list. */
export function counts(list) {
  const c = { n: 0, strong: 0, medium: 0, weak: 0 };
  for (const e of list) {
    if (!e.group) continue;
    c.n++;
    c[e.group]++;
  }
  return c;
}

/** Rows of a table: every size bucket with how many bets it has and the known hands in it. */
function table(list, buckets, sizeOf) {
  return buckets.map((b) => {
    const mine = list.filter((e) => bucketOf(sizeOf(e), buckets) === b);
    return { id: b.id, label: b.label, long: b.long, bets: mine.length, ...counts(mine) };
  });
}

/** The cut among `cuts` that splits the known hands most evenly: {cut, words, lo, hi} as counts. */
function evenSplit(known, sizeOf, cuts) {
  let best = null;
  for (const c of cuts) {
    const lo = counts(known.filter((e) => sizeOf(e) < c.cut));
    const hi = counts(known.filter((e) => sizeOf(e) >= c.cut));
    const m = Math.min(lo.n, hi.n);
    if (!best || m > best.m) best = { cut: c.cut, words: c, lo, hi, m };
  }
  return best;
}

/**
 * Whether one side of a split rarely has a kind of hand (`group`): at most RULES.rarely of its
 * hands, and at most half as often as the other side. The second part matters because flop and
 * turn bets are seen only at showdown, where weak hands arrive less often at every size.
 */
function rare(side, other, group) {
  if (side.n < RULES.minSide || other.n < RULES.minSide) return false;
  const a = side[group] / side.n;
  const b = other[group] / other.n;
  if (!(a <= RULES.rarely && b >= 2 * a && b - a >= 0.1)) return false;
  // Clear when even the high end of what the share could be (a 95% one-sided bound) is low.
  return wilsonHigh(side[group], side.n) <= RULES.rarelyClear ? "clear" : "possible";
}

/** The upper end of a one-sided Wilson interval for k of n (z = 1.645, about 95%). */
export function wilsonHigh(k, n, z = 1.645) {
  if (!n) return 1;
  const p = k / n;
  const z2 = z * z;
  return (p + z2 / (2 * n) + z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
}

/**
 * Whether sizes go with strength in a list of bets or raises: {test, level, dir ("bigger": strong
 * hands use bigger sizes, or "smaller"), cut, lo, hi, sides: {hiStrong, loWeak, loStrong,
 * hiWeak}} where a side is true when it's exploitable. `level` is null unless the test passes
 * and at least one side is exploitable.
 */
function sizeTell(list, sizeOf, cuts) {
  const known = list.filter((e) => e.group);
  const test = rankTest(known.map((e) => ({ stratum: `${e.street}|${e.players === 2 ? 2 : 3}`, size: sizeOf(e), strong: e.group === "strong" })));
  if (!test) return null;
  const { cut, words, lo, hi } = evenSplit(known, sizeOf, cuts);
  const dir = test.auc >= 0.5 ? "bigger" : "smaller";
  const sides = dir === "bigger"
    ? { hiStrong: rare(hi, lo, "weak"), loWeak: rare(lo, hi, "strong") }
    : { loStrong: rare(lo, hi, "weak"), hiWeak: rare(hi, lo, "strong") };
  const test_ = levelOf(test);
  const side = Object.values(sides).includes("clear") ? "clear" : Object.values(sides).some(Boolean) ? "possible" : null;
  const level = !test_ || !side ? null : test_ === "clear" && side === "clear" ? "clear" : "possible";
  return { test, level, dir, cut, words, lo, hi, sides };
}

/**
 * The chances of `k` or fewer, and `k` or more, successes in independent tries with chances `ps`
 * (a Poisson binomial): {low, high}. Exact up to 1,000 tries, a normal approximation beyond.
 */
export function tails(ps, k) {
  if (ps.length > 1000) {
    const mean = ps.reduce((t, p) => t + p, 0);
    const sd = Math.sqrt(ps.reduce((t, p) => t + p * (1 - p), 0)) || 1;
    return { low: normalCdf((k + 0.5 - mean) / sd), high: 1 - normalCdf((k - 0.5 - mean) / sd) };
  }
  let dist = [1];
  for (const p of ps) {
    const next = new Array(dist.length + 1).fill(0);
    for (let j = 0; j < dist.length; j++) {
      next[j] += dist[j] * (1 - p);
      next[j + 1] += dist[j] * p;
    }
    dist = next;
  }
  let low = 0;
  let high = 0;
  for (let j = 0; j < dist.length; j++) {
    if (j <= k) low += dist[j];
    if (j >= k) high += dist[j];
  }
  return { low: Math.min(1, low), high: Math.min(1, high) };
}

/** The standard normal distribution function (Abramowitz and Stegun 7.1.26). */
function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * (Math.abs(z) / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * Bluffs in heads-up river bets against the balanced share for their sizes: {n, bluffs,
 * expected, z, p (the chance of a count this far off by luck), side ("under" | "over" | null),
 * level, rows: per bucket {id, label, n, bluffs, balanced}}. A bluff here is a hand with no pair
 * of its own.
 */
function riverCheck(bets) {
  const known = bets.filter((e) => e.group);
  if (!known.length) return null;
  let bluffs = 0;
  let expected = 0;
  let v = 0;
  for (const e of known) {
    const b = balancedBluffs(e.frac);
    expected += b;
    v += b * (1 - b);
    if (e.group === "weak") bluffs++;
  }
  const z = v > 0 ? (bluffs - expected) / Math.sqrt(v) : 0;
  const ratio = expected > 0 ? bluffs / expected : 1;
  const dir = ratio <= RULES.bluffEffect[0] ? "under" : ratio >= RULES.bluffEffect[1] ? "over" : null;
  const t = dir ? tails(known.map((e) => balancedBluffs(e.frac)), bluffs) : null;
  const p = !t ? 1 : dir === "under" ? t.low : t.high;
  const level = known.length < RULES.minRiver ? null : p <= RULES.pClear ? "clear" : p <= RULES.pPossible ? "possible" : null;
  const rows = BUCKETS.map((b) => {
    const mine = known.filter((e) => bucketOf(betSize(e)) === b);
    return {
      id: b.id, label: b.label, long: b.long, n: mine.length,
      bluffs: mine.filter((e) => e.group === "weak").length,
      balanced: mine.length ? mine.reduce((t, e) => t + balancedBluffs(e.frac), 0) / mine.length : balancedBluffs(b.typical),
    };
  });
  return { n: known.length, bluffs, expected, z, p, side: level ? dir : null, level, rows };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};

/**
 * Open sizes: {seats: [{pos, n, usual, low, high}], test, level, dir, ratio (premium opens
 * against the usual size from the seat), premium: {n, avg}, other: {n, avg}} for opens in
 * unopened pots. The usual size to compare with is the median of the other shown hands' opens
 * from the seat, or of all its opens when fewer than three were shown.
 */
function openCheck(opens) {
  const bySeat = new Map();
  for (const e of opens) {
    if (!bySeat.has(e.pos)) bySeat.set(e.pos, []);
    bySeat.get(e.pos).push(e);
  }
  const seats = [...bySeat].map(([pos, list]) => {
    const xs = list.map((e) => e.to);
    const others = list.filter((e) => e.cls && !e.premium).map((e) => e.to);
    return { pos, n: xs.length, usual: median(xs), base: others.length >= 3 ? median(others) : median(xs), low: Math.min(...xs), high: Math.max(...xs) };
  }).sort((a, b) => SEATS.indexOf(a.pos) - SEATS.indexOf(b.pos));
  const usual = new Map(seats.map((s) => [s.pos, s.base]));
  const known = opens.filter((e) => e.cls);
  const test = rankTest(known.map((e) => ({ stratum: e.pos, size: openSize(e), strong: e.premium })));
  const side = (list) => ({ n: list.length, avg: list.length ? list.reduce((t, e) => t + e.to, 0) / list.length : null });
  const premium = known.filter((e) => e.premium);
  const ratio = premium.length ? premium.reduce((t, e) => t + e.to / usual.get(e.pos), 0) / premium.length : null;
  const dir = test && test.auc < 0.5 ? "smaller" : "bigger";
  const far = ratio !== null && (dir === "bigger" ? ratio >= RULES.openRatio : ratio <= 1 / RULES.openRatio);
  return {
    seats, test, dir, ratio, level: far ? levelOf(test) : null,
    premium: side(premium), other: side(known.filter((e) => !e.premium)),
  };
}

// ---- Reads -------------------------------------------------------------------------------------

const pctText = (x) => `${Math.round(x * 100)}%`;
const num = (x) => (Math.round(x * 10) / 10).toString();

/** "9 strong, 1 medium and 0 weak of 10" */
function mix(c) {
  return `${c.strong} strong, ${c.medium} medium and ${c.weak} weak of ${c.n}`;
}

// What each read means, and what to do about it: against other players, or as your own leak.
const TODO = {
  betHiStrong: ["Fold more of your medium hands to their big bets.", "A player who notices can fold to your big bets: bet some draws and bluffs big too."],
  betLoWeak: ["Raise or float their small bets more often.", "A player who notices can raise or float your small bets: bet some strong hands small too."],
  betLoStrong: ["Give their small bets credit: call your medium hands rather than raise, and fold the weakest.", "A player who notices will respect your small bets: bet some bluffs small too."],
  betHiWeak: ["Call their big bets wider with your bluff catchers.", "A player who notices will call your big bets wide: bet some strong hands big too."],
  riverUnder: ["Fold your bluff catchers to their river bets.", "A player who notices can fold all but strong hands to your river bets: bluff more on the river."],
  riverOver: ["Call their river bets wider with your bluff catchers.", "A player who notices can call your river bets wide: bluff less on the river."],
  raiseLoStrong: ["Give their small raises and min-raises credit.", "Your small raises give your hand away: raise one size with strong hands and bluffs."],
  raiseHiWeak: ["Call their big raises wider.", "Your big raises are often bluffs: raise one size with strong hands and bluffs."],
  raiseHiStrong: ["Fold more to their big raises.", "Your big raises give your hand away: raise one size with strong hands and bluffs."],
  raiseLoWeak: ["Call or re-raise their small raises more often.", "Your small raises are often weak: raise one size with strong hands and bluffs."],
  openBigger: ["When they open bigger than usual, give them a big hand.", "Your open size gives your hand away: open the same size with every hand from a seat."],
  openSmaller: ["When they open smaller than usual, be careful: it's often a big pair or AK.", "Your open size gives your hand away: open the same size with every hand from a seat."],
};

/** The reads in a report: [{id, level, text, detail, todo, z}], clear ones and the strongest first. */
function readsOf(r, own) {
  const out = [];
  const todo = (id) => TODO[id][own ? 1 : 0];
  const add = (id, level, z, text, detail, ids) => out.push({ id, level, z: Math.abs(z), text, detail, todo: ids.map(todo).join(" ") });
  const shownWord = own ? "" : " shown";
  const bet = r.betTell;
  if (bet?.level) {
    const detail = `${bet.words.hi}: ${mix(bet.hi)}${shownWord}. ${bet.words.lo}: ${mix(bet.lo)}${shownWord}.`;
    const s = bet.sides;
    if (bet.dir === "bigger") {
      const text = s.hiStrong && s.loWeak ? "Big bets are strong and small bets weak" : s.hiStrong ? "Big bets are rarely weak" : "Small bets are rarely strong";
      add("bets", bet.level, bet.test.z, text, detail, [s.hiStrong && "betHiStrong", s.loWeak && "betLoWeak"].filter(Boolean));
    } else {
      const text = s.loStrong && s.hiWeak ? "Small bets are strong and big bets weak" : s.loStrong ? "Small bets are rarely weak" : "Big bets are rarely strong";
      add("bets", bet.level, bet.test.z, text, detail, [s.loStrong && "betLoStrong", s.hiWeak && "betHiWeak"].filter(Boolean));
    }
  }
  const river = r.river;
  if (river?.level) {
    const detail = `${river.bluffs} of ${river.n} heads-up river bets${own ? "" : " called and shown"} were bluffs (no pair); at those sizes a balanced player bluffs about ${Math.round(river.expected)} (${pctText(river.expected / river.n)}).`;
    if (river.side === "under") add("river", river.level, river.z, "River bets are rarely bluffs", detail, ["riverUnder"]);
    else add("river", river.level, river.z, "River bets are often bluffs", detail, ["riverOver"]);
  }
  const raise = r.raiseTell;
  if (raise?.level) {
    const detail = `${raise.words.hi}: ${mix(raise.hi)}${shownWord}. ${raise.words.lo}: ${mix(raise.lo)}${shownWord}.`;
    const s = raise.sides;
    if (raise.dir === "smaller") {
      const text = s.loStrong && s.hiWeak ? "Small raises are strong and big raises weak" : s.loStrong ? "Small raises are rarely weak" : "Big raises are rarely strong";
      add("raises", raise.level, raise.test.z, text, detail, [s.loStrong && "raiseLoStrong", s.hiWeak && "raiseHiWeak"].filter(Boolean));
    } else {
      const text = s.hiStrong && s.loWeak ? "Big raises are strong and small raises weak" : s.hiStrong ? "Big raises are rarely weak" : "Small raises are rarely strong";
      add("raises", raise.level, raise.test.z, text, detail, [s.hiStrong && "raiseHiStrong", s.loWeak && "raiseLoWeak"].filter(Boolean));
    }
  }
  const open = r.open;
  if (open?.level) {
    const detail = `JJ or better and AK opened to ${num(open.premium.avg)}bb on average (${open.premium.n}${shownWord}), ${num(open.ratio)} times the usual size from the seat; other${shownWord} hands to ${num(open.other.avg)}bb (${open.other.n}).`;
    if (open.dir === "bigger") add("opens", open.level, open.test.z, "Opens bigger with big pairs and AK", detail, ["openBigger"]);
    else add("opens", open.level, open.test.z, "Opens smaller with big pairs and AK", detail, ["openSmaller"]);
  }
  return out.sort((a, b) => (a.level === "clear" ? 0 : 1) - (b.level === "clear" ? 0 : 1) || b.z - a.z);
}

/**
 * What a player's (or the pool's, or your) sizes say: {bets, known, raises, streets: [{street,
 * rows, raises}] for the flop, turn and river, all: {rows, raises}, betTell, raiseTell, river,
 * open, reads}. `own` is for your own bets, whose hands are all known.
 */
export function sizingReport(events, { own = false } = {}) {
  const bets = events.filter((e) => e.kind === "bet" && !e.allin);
  const raises = events.filter((e) => e.kind === "raise" && !e.allin);
  const opens = events.filter((e) => e.kind === "open" && !e.allin && !e.limpers && !e.straddle);
  const r = {
    bets: bets.length,
    known: bets.filter((e) => e.group).length,
    raises: raises.length,
    streets: [1, 2, 3].map((street) => ({
      street,
      rows: table(bets.filter((e) => e.street === street), BUCKETS, betSize),
      raises: table(raises.filter((e) => e.street === street), RAISE_BUCKETS, raiseSize),
    })),
    all: { rows: table(bets, BUCKETS, betSize), raises: table(raises, RAISE_BUCKETS, raiseSize) },
    betTell: sizeTell(bets, betSize, BET_CUTS),
    raiseTell: sizeTell(raises, raiseSize, RAISE_CUTS),
    river: riverCheck(bets.filter((e) => e.street === 3 && e.players === 2)),
    open: openCheck(opens),
  };
  r.reads = readsOf(r, own);
  return r;
}

/** The players with a sizing tell: [{key, site, name, report, reads}], clear ones and the strongest first. */
export function playersWithTells(players) {
  const out = [];
  for (const p of players.values()) {
    const report = sizingReport(p.events);
    if (report.reads.length) out.push({ key: p.key, site: p.site, name: p.name, report, reads: report.reads });
  }
  const best = (x) => [x.reads.some((r) => r.level === "clear") ? 0 : 1, -Math.max(...x.reads.map((r) => r.z))];
  return out.sort((a, b) => {
    const [x1, y1] = best(a);
    const [x2, y2] = best(b);
    return x1 - x2 || y1 - y2;
  });
}
