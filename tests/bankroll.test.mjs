// Tests for the bankroll tracker (web/js/bankroll.js): sessions from hand histories, logged
// sessions, win rates, all-in luck and leaks in money.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseHand } from "../web/js/hhparse.js";
import * as H from "../web/js/hands.js";
import * as B from "../web/js/bankroll.js";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
const PACK = JSON.parse(read("../web/data/preflop/100bb-rake.json"));

/** A PokerStars hand at $0.25/$0.50 (or other stakes) at a time, from seat lines and actions. */
function stars({ id, t, lines, sb = "0.25", bb = "0.50", summary = ["Total pot $1 | Rake $0.05"] }) {
  const d = new Date(t);
  const stamp = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}:00`;
  return [
    `PokerStars Hand #${id}:  Hold'em No Limit ($${sb}/$${bb} USD) - ${stamp} ET`,
    "Table 'Test' 6-max Seat #1 is the button",
    "Seat 1: Hero ($50 in chips)", "Seat 2: sbP ($50 in chips)", "Seat 3: bbP ($50 in chips)",
    "Seat 4: utgP ($50 in chips)", "Seat 5: hjP ($50 in chips)", "Seat 6: coP ($50 in chips)",
    `sbP: posts small blind $${sb}`, `bbP: posts big blind $${bb}`,
    "*** HOLE CARDS ***",
    ...lines,
    "*** SUMMARY ***",
    ...summary,
  ].join("\n");
}

/** Hero on the button opens 72o (a mistake in the chart) and the blinds fold: +0.75bb... with the dead blinds. */
function stealHand(id, t, cards = "7d 2c") {
  return parseHand(stars({ id, t, lines: [`Dealt to Hero [${cards}]`, "utgP: folds", "hjP: folds", "coP: folds", "Hero: raises $0.75 to $1.25", "sbP: folds", "bbP: folds",
    "Uncalled bet ($0.75) returned to Hero", "Hero collected $1.25 from pot"], summary: ["Total pot $1.25 | Rake $0"] })).hand;
}

/** Hero folds on the button: 0bb. */
function foldHand(id, t) {
  return parseHand(stars({ id, t, lines: ["Dealt to Hero [Ah Kd]", "utgP: folds", "hjP: folds", "coP: folds", "Hero: folds", "sbP: raises $1 to $1.50", "bbP: folds",
    "Uncalled bet ($1) returned to sbP", "sbP collected $1 from pot"], summary: ["Total pot $1 | Rake $0"] })).hand;
}

function row(hand) {
  const pre = H.gradePreflop(hand, PACK);
  return { hand, chart: { id: "100bb-rake", pack: PACK }, pre, post: null, sum: H.handSummary(hand, pre, null) };
}

const T0 = new Date(2026, 10, 20, 20, 0).getTime();
const MIN = 60000;

test("sessions from hand histories: split at a 30 minute break, with results, rake and the solver's grades", () => {
  const hands = [
    stealHand("1", T0), foldHand("2", T0 + 2 * MIN), stealHand("3", T0 + 10 * MIN, "As Ks"),
    // 45 minutes later: a new session
    stealHand("4", T0 + 55 * MIN), foldHand("5", T0 + 57 * MIN),
  ];
  assert.ok(hands.every(Boolean));
  const sessions = B.handSessions(hands.map(row));
  assert.equal(sessions.length, 2);
  const [late, early] = sessions; // newest first
  assert.equal(early.hands, 3);
  assert.equal(late.hands, 2);
  assert.equal(early.cur, "$");
  assert.equal(early.label, "$0.25/$0.50");
  // Each steal wins the blinds: 0.25 + 0.50 = $0.75, 1.5bb.
  assert.equal(early.money, 1.5);
  assert.equal(early.netBb, 3);
  assert.ok(early.mins >= 10 && early.mins < 12);
  // 72o is a mistake on the button in the chart, AKs isn't.
  assert.ok(early.graded >= 3);
  assert.ok(early.mistakes >= 1);
  assert.ok(early.lossBb > 0);
  assert.deepEqual(early.keys, ["PokerStars|1", "PokerStars|2", "PokerStars|3"]);
  const r = B.winRates(sessions);
  assert.equal(r.hands, 5);
  assert.ok(Math.abs(r.per100 - (4.5 / 5) * 100) < 1e-9);
  assert.ok(r.lossPer100 > 0);
});

test("logged sessions: stakes as people write them, results in money and bb, by stake and by tag", () => {
  assert.deepEqual(B.parseStakes("$1/$2"), { sb: 1, bb: 2, cur: "$" });
  assert.deepEqual(B.parseStakes("0.25/0.5"), { sb: 0.25, bb: 0.5, cur: "" });
  assert.deepEqual(B.parseStakes("NL50"), { sb: 0.25, bb: 0.5, cur: "$" });
  assert.equal(B.parseStakes("2/1"), null);
  assert.equal(B.parseStakes("hello"), null);
  const data = B.emptyData();
  const add = (o) => data.sessions.push(B.cleanSession({ venue: "live", sb: 1, bb: 2, cur: "$", buyin: 200, ...o }));
  add({ id: "a", t: T0, mins: 240, cashout: 450, tags: ["A-game"] });
  add({ id: "b", t: T0 + 86400000, mins: 120, cashout: 0, tags: ["Tilted", "Tired"] });
  add({ id: "c", t: T0 + 2 * 86400000, mins: 180, cashout: 260, tags: ["Tired"] });
  assert.equal(B.cleanSession({ t: "x", bb: 2, buyin: 1, cashout: 2 }), null);
  const list = B.allSessions(data, []);
  assert.deepEqual(list.map((s) => s.id), ["c", "b", "a"]);
  const t = B.totals(list);
  assert.equal(t.money.$, 250 - 200 + 60);
  const r = B.winRates(list);
  assert.equal(r.per100, null); // no hand counts
  assert.ok(Math.abs(r.perHour - (55 / 9)) < 1e-9); // 110 / 2 = 55bb over 9 hours
  const stakes = B.byStake(list);
  assert.equal(stakes.length, 1);
  assert.equal(stakes[0].label, "$1/$2");
  const tags = B.byTag(list);
  const tired = tags.find((x) => x.tag === "Tired");
  assert.equal(tired.sessions.length, 2);
  assert.equal(tired.totals.money.$, -200 + 60);
  // The bankroll after each session (counted when it ends) and move, from a starting amount.
  const series = B.bankrollSeries(list, [{ id: "m", t: T0 + 1000, amount: -100, note: "cashout" }], { start: 1000, cur: "$" });
  assert.deepEqual(series.map((p) => p.value), [1000, 900, 1150, 950, 1010]);
  assert.equal(B.buyinsAt(1010, [{ bb: 2 }], 30)[0].ok, false);
  assert.equal(B.buyinsAt(1010, [{ bb: 0.25 }], 30)[0].ok, true);
});

test("storage drops what isn't a session, and a backup merges without duplicates", () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  mem.set(B.STORE, JSON.stringify({ sessions: [{ id: "x", t: T0, bb: 2, buyin: 100, cashout: 150 }, { nonsense: true }, null], moves: [{ amount: "abc" }], notes: { "hh|1": { tags: ["Tired", "Tired", 3] } } }));
  const d = B.loadBankroll(storage);
  assert.equal(d.sessions.length, 1);
  assert.equal(d.moves.length, 0);
  assert.deepEqual(d.notes["hh|1"].tags, ["Tired", "3"]);
  assert.ok(B.saveBankroll(d, storage));
  const backup = JSON.stringify({ sessions: [{ id: "x", t: T0, bb: 2, buyin: 100, cashout: 150 }, { id: "y", t: T0 + 1, bb: 2, buyin: 100, cashout: 50 }] });
  const merged = B.mergeBackup(d, backup);
  assert.equal(merged.added, 1);
  assert.equal(merged.data.sessions.length, 2);
  const csv = B.sessionsCsv(B.allSessions(merged.data, []));
  assert.equal(csv.split("\n").length, 3);
  assert.match(csv.split("\n")[1], /"live"/);
});

test("all-in luck: equity when the money went in, against the result", () => {
  // AA all-in preflop against KK and loses: equity about 82%, so the luck is about -0.82 * pot.
  const hand = parseHand(stars({ id: "9", t: T0, lines: [
    "Dealt to Hero [Ah Ad]", "utgP: folds", "hjP: folds", "coP: folds", "Hero: raises $1 to $1.50", "sbP: folds",
    "bbP: raises $48.50 to $49.50 and is all-in", "Hero: calls $48 and is all-in",
    "*** FLOP *** [Kc 7d 2s]", "*** TURN *** [Kc 7d 2s] [9h]", "*** RIVER *** [Kc 7d 2s 9h] [3c]",
    "*** SHOW DOWN ***", "bbP: shows [Kh Kd] (three of a kind, Kings)", "Hero: shows [Ah Ad] (a pair of Aces)", "bbP collected $96.25 from pot"],
    summary: ["Total pot $99.25 | Rake $3"] })).hand;
  assert.ok(hand);
  assert.equal(hand.net, -99);
  const l = B.allInLuck(hand);
  assert.ok(l);
  assert.equal(l.street, 0);
  assert.ok(Math.abs(l.equity - 0.82) < 0.015, `equity ${l.equity}`);
  // Expected: 0.82 * (198.5 - 6) - 99 = about +59bb; the luck is about -159bb.
  assert.ok(l.expected > 50 && l.expected < 65, `expected ${l.expected}`);
  assert.ok(l.luck < -150);
  // The same equity every time.
  assert.equal(B.allInLuck(hand).equity, l.equity);
  // Exact on the turn: AhAd vs KhKd on Kc7d2s9h, the aces need one of the two aces left (2/44).
  assert.ok(Math.abs(B.equityExact("AhAd", "KhKd", "Kc7d2s9h") - 2 / 44) < 1e-9);
  // No luck to measure: a hand that wasn't all-in.
  assert.equal(B.allInLuck(stealHand("10", T0)), null);
});

test("leaks in money and mistakes against results", () => {
  const hands = [];
  for (let i = 0; i < 6; i++) {
    // Six sessions a day apart, 25 hands each; the odd ones have more 72o opens.
    for (let k = 0; k < 25; k++) {
      const t = T0 + i * 86400000 + k * MIN;
      hands.push(k < (i % 2 ? 10 : 2) ? stealHand(`${i}-${k}`, t) : foldHand(`${i}-${k}`, t));
    }
  }
  const sessions = B.handSessions(hands.map(row));
  assert.equal(sessions.length, 6);
  const leaks = B.leakCosts(sessions);
  assert.ok(leaks.length >= 1);
  const top = leaks[0];
  assert.match(top.label, /Opens, BTN/);
  assert.ok(top.per100 > 0);
  // Money per 1,000 hands at $0.50 a big blind.
  assert.ok(Math.abs(top.money1k - top.per100 * 10 * 0.5) < 1e-9);
  const mv = B.mistakesVsResults(sessions);
  assert.equal(mv.clean.sessions, 3);
  assert.ok(mv.sloppy.loss100 > mv.clean.loss100);
  const costly = B.costliestHands(sessions[0], 3);
  assert.ok(costly.length >= 1 && costly[0].loss > 0);
});
