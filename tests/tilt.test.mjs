// Tests for tilt and session quality (web/js/tilt.js, web/js/tiltrules.js): the spots after big
// pots, being stuck and late in a session; the regression that tells overlapping spots apart;
// session grades; your tags against the solver; and the Live tab's warnings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseHand } from "../web/js/hhparse.js";
import * as H from "../web/js/hands.js";
import * as T from "../web/js/tilt.js";
import * as TR from "../web/js/tiltrules.js";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
const PACK = JSON.parse(read("../web/data/preflop/100bb-rake.json"));
const T0 = new Date(2026, 10, 2, 20, 0).getTime(); // 8 PM local
const MIN = 60000;

/** A seeded random number generator, so the made-up hands are the same every run. */
function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A made-up hand record, the shape sessionsOf gives. */
function rec(i, over = {}) {
  return { key: `h${i}`, t: T0 + i * MIN, i, mins: i, net: 0, before: 0, vpip: false, pfr: false, graded: true, pre: 0, post: null, cards: "AhKd", pos: "BTN", ...over };
}

/** A made-up session from hand records, with `before` and `i` filled in. */
function session(id, hands, t = hands[0]?.t ?? T0) {
  let before = 0;
  const list = hands.map((h, i) => {
    const out = { ...h, i, before };
    before += h.net;
    return out;
  });
  return { id, site: "PokerStars", t, end: list.at(-1).t, mins: list.at(-1).mins + 1, label: "$0.25/$0.50", bb: 0.5, cur: "$", netBb: before, hands: list };
}

// ---- Rules ---------------------------------------------------------------------------------------

test("your rules are kept within bounds, and saved with the findings", () => {
  assert.deepEqual(TR.cleanRules({}), TR.RULES);
  assert.deepEqual(TR.cleanRules({ stopLoss: "3", maxHours: 100, bigPot: 2, after: 12.6 }), { stopLoss: 3, maxHours: 24, bigPot: 5, after: 13 });
  assert.deepEqual(TR.cleanRules({ stopLoss: -1, maxHours: "x" }), { ...TR.RULES });
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  assert.deepEqual(TR.loadTilt(storage), { rules: TR.RULES, found: null });
  assert.ok(TR.saveTilt({ rules: { stopLoss: 1.5 }, found: { t: 1, drop: { hours: 3 } } }, storage));
  assert.deepEqual(TR.loadTilt(storage), { rules: { ...TR.RULES, stopLoss: 1.5 }, found: { t: 1, drop: { hours: 3 } } });
  // tilt.js hands the same functions on.
  assert.equal(T.loadTilt, TR.loadTilt);
});

// ---- Spots -------------------------------------------------------------------------------------

test("the spots: the hands after a big loss, a bad beat or a big win, stuck, and late", () => {
  const rules = { ...TR.RULES, after: 2, bigPot: 30, stopLoss: 1, maxHours: 1 };
  const s = session("s", [
    rec(0), rec(1, { net: -40 }), rec(2), rec(3), rec(4),
    rec(5, { net: -60, beat: { equity: 0.8, street: 0, lost: 60 } }), rec(6), rec(7, { net: 35 }), rec(8),
    rec(9, { mins: 61 }),
  ]);
  const st = T.statesOf(s, rules);
  const on = (k) => st.map((x, i) => (x[k] ? i : null)).filter((i) => i !== null);
  assert.deepEqual(on("afterLoss"), [2, 3]); // the 2 hands after hand 1
  assert.deepEqual(on("afterBeat"), [6, 7]); // a bad beat isn't a big loss as well
  assert.deepEqual(on("afterWin"), [8, 9]);
  assert.deepEqual(on("stuck"), [6, 7]); // down 100bb or more before the hand (-40 - 60), until the 35bb pot
  assert.deepEqual(on("late"), [9]);
});

test("a group's numbers: VPIP, PFR, EV lost per 100 graded hands, after the flop only when analyzed", () => {
  const hands = [rec(0, { vpip: true, pfr: true, pre: 0.2 }), rec(1, { vpip: true, pre: 0 }), rec(2, { pre: 0.1, post: 1 }), rec(3, { graded: false, pre: 0 })];
  const s = T.statsOf(hands);
  assert.equal(s.n, 4);
  assert.equal(s.vpip, 0.5);
  assert.equal(s.pfr, 0.25);
  assert.equal(s.graded, 3);
  assert.ok(Math.abs(s.pre - 10) < 1e-9); // (0.2 + 0 + 0.1) / 3 per hand
  assert.equal(s.analyzed, 1);
  assert.equal(s.post, 100);
  assert.equal(T.statsOf([rec(0)]).post, null);
});

// ---- Telling spots apart -------------------------------------------------------------------------

test("least squares: exact coefficients, and null when two columns always go together", () => {
  const X = [];
  const y = [];
  for (let i = 0; i < 40; i++) {
    const a = i % 2;
    const b = Math.floor(i / 2) % 3 === 0 ? 1 : 0;
    X.push([1, a, b]);
    y.push(1 + 2 * a - 3 * b);
  }
  const res = T.ols(X, y);
  assert.deepEqual(res.beta.map((v) => Math.round(v * 1e9) / 1e9), [1, 2, -3]);
  assert.ok(res.se.every((v) => v < 1e-6));
  assert.equal(T.ols(X.map((r) => [1, r[1], r[1]]), y), null);
});

test("each spot's own effect: a spot that overlaps one where you play worse isn't blamed for it", () => {
  // Late in sessions you play 20 points more hands and lose more; big wins mostly come late, but
  // change nothing. Compared with your usual play on their own, the hands after big wins look
  // worse; the regression puts it on being late.
  const random = rng(7);
  const flat = [];
  for (let i = 0; i < 6000; i++) {
    const late = i % 3 === 0;
    const afterWin = late ? random() < 0.6 : random() < 0.05;
    const h = rec(i, { vpip: random() < (late ? 0.42 : 0.22), pre: (late ? 0.08 : 0.05) * (random() < 0.5 ? 0 : 2) });
    flat.push({ h, st: { afterLoss: false, afterBeat: false, afterWin, stuck: false, late } });
  }
  const effects = T.stateEffects(flat, ["afterWin", "late"]);
  assert.ok(Math.abs(effects.late.vpip - 0.2) < 0.04, `late VPIP ${effects.late.vpip}`);
  assert.ok(Math.abs(effects.afterWin.vpip) < 0.04, `after a win VPIP ${effects.afterWin.vpip}`);
  assert.ok(Math.abs(effects.late.pre - 3) < 1, `late EV ${effects.late.pre}`);
  const base = T.statsOf(flat.filter((x) => !x.st.afterWin && !x.st.late).map((x) => x.h));
  assert.equal(T.judge(effects.late, base).verdict, "worse");
  assert.equal(T.judge(effects.afterWin, base).verdict, "same");
  // The plain comparison would have called the hands after a win worse too.
  const wins = T.statsOf(flat.filter((x) => x.st.afterWin).map((x) => x.h));
  assert.equal(T.compare(wins, base).verdict, "worse");
});

test("comparisons need enough hands, and a few points of VPIP aren't a change", () => {
  const random = rng(3);
  const make = (n, vpip, offset = 0) => Array.from({ length: n }, (_, i) => rec(offset + i, { vpip: random() < vpip, pre: random() < 0.1 ? 0.5 : 0 }));
  const base = T.statsOf(make(2000, 0.22));
  assert.equal(T.compare(T.statsOf(make(30, 0.6)), base).verdict, "few");
  const looser = T.compare(T.statsOf(make(600, 0.35)), base);
  assert.equal(looser.verdict, "worse");
  assert.ok(looser.looser);
  assert.equal(T.compare(T.statsOf(make(600, 0.23)), base).verdict, "same");
});

// ---- The report --------------------------------------------------------------------------------

/**
 * Sessions of made-up play: 22% VPIP and a small EV loss normally, 40% VPIP and twice the loss for
 * 20 hands after a pot of 30bb or more is lost, and worse again after 4 hours.
 */
function madeUpSessions(n = 12, hands = 330, seed = 11) {
  const random = rng(seed);
  const out = [];
  for (let k = 0; k < n; k++) {
    const t0 = T0 + k * 2 * 86400000;
    let since = Infinity;
    const list = [];
    for (let i = 0; i < hands; i++) {
      const mins = i; // a hand a minute: 5.5 hours
      const tilted = since <= 20;
      const late = mins >= 240;
      const vp = tilted ? 0.4 : late ? 0.32 : 0.22;
      const vpip = random() < vp;
      const loss = (tilted ? 0.1 : late ? 0.08 : 0.05) * (random() < 0.5 ? 0 : 2);
      const big = random() < 0.012 ? (random() < 0.5 ? -40 : 40) : 0;
      list.push(rec(i, { t: t0 + mins * MIN, mins, vpip, pfr: vpip && random() < 0.7, pre: loss, net: big || (random() - 0.5) * 4 }));
      since = big < 0 ? 1 : since + 1;
    }
    out.push(session(`hh|${k}`, list, t0));
  }
  return out;
}

test("the report: worse after big losses and late, your usual play, the cost and when play drops", () => {
  const sessions = madeUpSessions();
  const r = T.tiltReport(sessions, { ...TR.RULES, maxHours: 4 });
  assert.equal(r.hands, 12 * 330);
  const by = Object.fromEntries(r.states.map((s) => [s.id, s]));
  assert.equal(by.afterLoss.cmp.verdict, "worse");
  assert.ok(by.afterLoss.cmp.looser);
  assert.equal(by.late.cmp.verdict, "worse");
  assert.notEqual(by.afterWin.cmp.verdict, "worse");
  assert.equal(by.afterBeat.cmp.verdict, "few"); // no bad beats in these hands
  // Your usual play is the hands in none of the spots.
  assert.ok(Math.abs(r.base.vpip - 0.22) < 0.03, `usual VPIP ${r.base.vpip}`);
  assert.ok(r.cost > 0);
  assert.equal(r.cost, Math.round(r.states.reduce((t, s) => t + s.cost, 0) * 10) / 10);
  // Play drops after 4 hours, not before.
  assert.equal(r.drop?.hours, 4);
  assert.equal(r.hours.at(-1).cmp.verdict, "worse");
  // Sessions newest first, each graded, with its big pots.
  assert.ok(r.sessions[0].t > r.sessions[1].t);
  assert.ok(r.sessions.every((s) => ["A", "B", "C"].includes(s.grade)));
  assert.ok(r.sessions.some((s) => s.triggers.some((t) => t.kind === "loss")));
  // What the Live tab gets to quote.
  const found = T.findingsOf(r, 5);
  assert.equal(found.t, 5);
  assert.equal(found.drop.hours, 4);
  assert.ok(found.afterLoss.looser && found.afterLoss.vpip > found.afterLoss.baseVpip);
});

test("no tilt in steady play, and too few hands says so", () => {
  const random = rng(5);
  const steady = Array.from({ length: 8 }, (_, k) => session(`hh|${k}`, Array.from({ length: 300 }, (_, i) =>
    rec(i, { t: T0 + k * 86400000 + i * MIN, vpip: random() < 0.22, pre: random() < 0.5 ? 0 : 0.1, net: random() < 0.015 ? -40 : random() < 0.015 ? 40 : 0 })), T0 + k * 86400000));
  const r = T.tiltReport(steady, TR.RULES);
  assert.ok(r.states.every((s) => s.cmp.verdict !== "worse"), r.states.map((s) => `${s.id} ${s.cmp.verdict}`).join(", "));
  assert.equal(r.cost, 0);
  assert.equal(r.drop, null);
  assert.deepEqual(T.findingsOf(r, 1), { t: 1 });
  const small = T.tiltReport([steady[0]].map((s) => ({ ...s, hands: s.hands.slice(0, 25) })), TR.RULES);
  assert.ok(small.states.every((s) => s.cmp.verdict === "few"));
  assert.equal(small.sessions[0].grade, null); // fewer than 30 graded hands
});

test("session grades: a session that lost far more preflop than usual is C-game", () => {
  const random = rng(9);
  const list = Array.from({ length: 10 }, (_, k) => session(`hh|${k}`, Array.from({ length: 200 }, (_, i) =>
    rec(i, { t: T0 + k * 86400000 + i * MIN, vpip: random() < 0.22, pre: random() < 0.8 ? 0 : k === 3 ? 0.6 : k === 6 ? 0 : 0.15 })), T0 + k * 86400000));
  const r = T.tiltReport(list, TR.RULES);
  const grade = Object.fromEntries(r.sessions.map((s) => [s.id, s.grade]));
  assert.equal(grade["hh|3"], "C");
  assert.equal(grade["hh|6"], "A");
  assert.equal(grade["hh|1"], "B");
});

test("your tags against the solver: sessions you tagged Tilted lost more than the rest", () => {
  const random = rng(4);
  const list = Array.from({ length: 10 }, (_, k) => session(`hh|${k}`, Array.from({ length: 200 }, (_, i) =>
    rec(i, { t: T0 + k * 86400000 + i * MIN, vpip: random() < (k < 3 ? 0.4 : 0.22), pre: random() < 0.5 ? 0 : k < 3 ? 0.3 : 0.1 })), T0 + k * 86400000));
  const r = T.tiltReport(list, TR.RULES);
  const notes = { "hh|0": { tags: ["Tilted"] }, "hh|1": { tags: ["Tilted", "Tired"] }, "hh|2": { tags: ["Tilted"] }, "hh|5": { tags: ["A-game"] } };
  const tags = T.tagReport(r, notes);
  assert.deepEqual(tags.map((t) => t.tag), ["Tilted", "A-game", "Tired"]);
  const tilted = tags[0];
  assert.equal(tilted.sessions, 3);
  assert.equal(tilted.cmp.verdict, "worse");
  assert.ok(tilted.cmp.looser && tilted.cmp.worsePre);
  assert.equal(tilted.grades.C, 3);
});

// ---- From your hands -------------------------------------------------------------------------------

/** A PokerStars hand at $0.25/$0.50 at a time, from action lines. */
function stars({ id, t, lines, summary = ["Total pot $1 | Rake $0"] }) {
  const d = new Date(t);
  const stamp = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}:00`;
  return parseHand([
    `PokerStars Hand #${id}:  Hold'em No Limit ($0.25/$0.50 USD) - ${stamp} ET`,
    "Table 'Test' 6-max Seat #1 is the button",
    "Seat 1: Hero ($50 in chips)", "Seat 2: sbP ($50 in chips)", "Seat 3: bbP ($50 in chips)",
    "Seat 4: utgP ($50 in chips)", "Seat 5: hjP ($50 in chips)", "Seat 6: coP ($50 in chips)",
    "sbP: posts small blind $0.25", "bbP: posts big blind $0.50",
    "*** HOLE CARDS ***",
    ...lines,
    "*** SUMMARY ***",
    ...summary,
  ].join("\n")).hand;
}

const steal = (id, t) => stars({ id, t, lines: ["Dealt to Hero [7d 2c]", "utgP: folds", "hjP: folds", "coP: folds", "Hero: raises $0.75 to $1.25", "sbP: folds", "bbP: folds",
  "Uncalled bet ($0.75) returned to Hero", "Hero collected $1.25 from pot"], summary: ["Total pot $1.25 | Rake $0"] });
const fold = (id, t) => stars({ id, t, lines: ["Dealt to Hero [7h 2s]", "utgP: folds", "hjP: folds", "coP: folds", "Hero: folds", "sbP: raises $1 to $1.50", "bbP: folds",
  "Uncalled bet ($1) returned to sbP", "sbP collected $1 from pot"] });
// AA all in before the flop against KK, and KK hits: a bad beat of 99bb.
const beat = (id, t) => stars({ id, t, lines: [
  "Dealt to Hero [Ah Ad]", "utgP: folds", "hjP: folds", "coP: folds", "Hero: raises $1 to $1.50", "sbP: folds",
  "bbP: raises $48.50 to $49.50 and is all-in", "Hero: calls $48 and is all-in",
  "*** FLOP *** [Kc 7d 2s]", "*** TURN *** [Kc 7d 2s] [9h]", "*** RIVER *** [Kc 7d 2s 9h] [3c]",
  "*** SHOW DOWN ***", "bbP: shows [Kh Kd] (three of a kind, Kings)", "Hero: shows [Ah Ad] (a pair of Aces)", "bbP collected $96.25 from pot"],
  summary: ["Total pot $99.25 | Rake $3"] });

function row(hand) {
  const pre = H.gradePreflop(hand, PACK);
  return { hand, chart: { id: "100bb-rake", pack: PACK }, pre, post: null, sum: H.handSummary(hand, pre, null) };
}

test("sessions from your hands: in order, with VPIP, EV lost, the result so far and bad beats", () => {
  const hands = [fold("1", T0), steal("2", T0 + MIN), beat("3", T0 + 2 * MIN), fold("4", T0 + 3 * MIN), steal("5", T0 + 2 * 3600000)];
  assert.ok(hands.every(Boolean));
  const sessions = T.sessionsOf(hands.map(row));
  assert.equal(sessions.length, 2); // two hours apart: two sessions
  const [s] = sessions;
  assert.deepEqual(s.hands.map((h) => h.key), hands.slice(0, 4).map((h) => h.key));
  assert.deepEqual(s.hands.map((h) => h.vpip), [false, true, true, false]);
  assert.deepEqual(s.hands.map((h) => h.pfr), [false, true, true, false]);
  assert.ok(s.hands[1].pre > 0, "72o from the button is a mistake in the chart");
  assert.equal(s.hands[0].pre, 0);
  assert.ok(s.hands.every((h) => h.graded && h.post === null));
  assert.equal(s.hands[3].before, s.hands[0].net + s.hands[1].net + s.hands[2].net);
  assert.ok(s.hands[2].beat && s.hands[2].beat.equity > 0.8 && s.hands[2].beat.lost === 99);
  assert.ok(!s.hands[1].beat);
  // The bad beat starts its own spot: the hand after it.
  const st = T.statesOf(s, TR.RULES);
  assert.deepEqual(st.map((x) => x.afterBeat), [false, false, false, true]);
  assert.deepEqual(st.map((x) => x.afterLoss), [false, false, false, false]);
});

// ---- The Live tab ------------------------------------------------------------------------------

test("live warnings: past the stop-loss, past the longest session, when play drops and after a big loss", () => {
  const t = Date.now();
  const s = { t: t - 200 * MIN, bb: 2, buyins: [{ t, amount: 300 }], stack: 60, hands: [] };
  const rules = { ...TR.RULES, stopLoss: 1, maxHours: 3 };
  let w = TR.liveWarnings(s, { rules, now: t });
  assert.deepEqual(w.map((x) => x.id), ["stop", "time"]);
  assert.match(w[0].text, /down 1\.2 buy-ins, past your stop-loss of 1/);
  assert.match(w[1].text, /played 3 hours, past your limit of 3 hours\.$/);
  // With your hands showing your play drops after 2 hours, the time warning says so.
  w = TR.liveWarnings(s, { rules, found: { drop: { hours: 2 } }, now: t });
  assert.match(w[1].text, /Your hands show you play worse after 2 hours\./);
  // Before your limit, the drop has its own warning.
  w = TR.liveWarnings({ ...s, stack: 300, t: t - 150 * MIN }, { rules, found: { drop: { hours: 2 } }, now: t });
  assert.deepEqual(w.map((x) => x.id), ["drop"]);
  // A big pot just lost, with what your hands show after one.
  w = TR.liveWarnings({ ...s, stack: 300, t: t - 10 * MIN }, { rules, lastNet: -45, found: { afterLoss: { vpip: 0.33, baseVpip: 0.21, looser: true } }, now: t });
  assert.deepEqual(w.map((x) => x.id), ["loss"]);
  assert.match(w[0].text, /That pot cost you 45bb\. After a big loss you usually play looser \(VPIP 33% against 21%\) and worse for 20 hands\./);
  assert.deepEqual(TR.liveWarnings({ ...s, stack: 300, t: t - 10 * MIN }, { rules, lastNet: -10, now: t }), []);
  assert.deepEqual(TR.liveWarnings(null), []);
});
