// Tests for opponent profiles (web/js/opponents.js): stats from hand histories, player types and
// what to do against them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHand } from "../web/js/hhparse.js";
import * as O from "../web/js/opponents.js";

/** A PokerStars hand at $0.25/$0.50: Hero on the button, villains in the other seats. */
function stars(id, lines, summary = ["Total pot $1 | Rake $0"]) {
  return parseHand([
    `PokerStars Hand #${id}:  Hold'em No Limit ($0.25/$0.50 USD) - 2026/11/20 20:${String(id % 60).padStart(2, "0")}:00 ET`,
    "Table 'Test' 6-max Seat #1 is the button",
    "Seat 1: Hero ($50 in chips)", "Seat 2: Sam ($50 in chips)", "Seat 3: Bob ($50 in chips)",
    "Seat 4: Ute ($50 in chips)", "Seat 5: Hal ($50 in chips)", "Seat 6: Cora ($50 in chips)",
    "Sam: posts small blind $0.25", "Bob: posts big blind $0.50",
    "*** HOLE CARDS ***", "Dealt to Hero [Ah Kd]",
    ...lines, "*** SUMMARY ***", ...summary,
  ].join("\n")).hand;
}

/** Cora opens the CO, Hero 3-bets the button, Cora folds. */
const threeBetFold = (id) => stars(id, ["Ute: folds", "Hal: folds", "Cora: raises $0.75 to $1.25", "Hero: raises $2.50 to $3.75", "Sam: folds", "Bob: folds",
  "Cora: folds", "Uncalled bet ($2.50) returned to Hero", "Hero collected $3.25 from pot"]);

/** Hero opens the button, Bob calls in the BB, Hero c-bets, Bob folds (or calls and folds the turn). */
const cbet = (id, bob = "folds") => stars(id, ["Ute: folds", "Hal: folds", "Cora: folds", "Hero: raises $0.75 to $1.25", "Sam: folds", "Bob: calls $0.75",
  "*** FLOP *** [Kc 7d 2s]", "Bob: checks", "Hero: bets $0.80",
  ...(bob === "folds" ? ["Bob: folds", "Uncalled bet ($0.80) returned to Hero", "Hero collected $2.65 from pot"]
    : ["Bob: calls $0.80", "*** TURN *** [Kc 7d 2s] [9h]", "Bob: checks", "Hero: bets $2", "Bob: folds", "Uncalled bet ($2) returned to Hero", "Hero collected $4.25 from pot"])]);

/** Ute limps, Hal limps, everyone else folds or checks, Ute bets the flop, Hal calls to showdown and wins. */
const limped = (id) => stars(id, ["Ute: calls $0.50", "Hal: calls $0.50", "Cora: folds", "Hero: folds", "Sam: folds", "Bob: checks",
  "*** FLOP *** [Qc 8d 3s]", "Bob: checks", "Ute: bets $1", "Hal: calls $1", "Bob: folds",
  "*** TURN *** [Qc 8d 3s] [4h]", "Ute: checks", "Hal: checks", "*** RIVER *** [Qc 8d 3s 4h] [2c]", "Ute: bets $2", "Hal: calls $2",
  "*** SHOW DOWN ***", "Ute: shows [Jd Td] (high card Queen)", "Hal: shows [8h 6h] (a pair of Eights)", "Hal collected $8.25 from pot"], ["Total pot $8.75 | Rake $0.50"]);

test("preflop stats: opens, steals, 3-bets and folds to them", () => {
  const facts = O.handFacts(threeBetFold(1));
  const cora = facts.get("Cora");
  assert.equal(cora.pos, "CO");
  assert.deepEqual(cora.stats.steal, [1, 1]);
  assert.deepEqual(cora.stats.fold3bet, [1, 1]);
  assert.deepEqual(cora.stats.vpip, [1, 1]);
  // Bob faced a 3-bet, not a single raise: no chance to 3-bet.
  assert.equal(facts.get("Bob").stats.threebet, undefined);
  // UTG folded first in: a chance to open, not taken, and no steal chance.
  assert.deepEqual(facts.get("Ute").open, [0, 1]);
  assert.equal(facts.get("Ute").stats.steal, undefined);
});

test("flop and turn: c-bets, folds to them and barrels; a walk isn't a hand played", () => {
  const f1 = O.handFacts(cbet(2));
  assert.deepEqual(f1.get("Bob").stats.foldCbet, [1, 1]);
  assert.deepEqual(f1.get("Bob").stats.foldBBsteal, [0, 1]);
  assert.deepEqual(f1.get("Bob").stats.threebet, [0, 1]);
  assert.deepEqual(f1.get("Bob").stats.sawFlop, [1, 1]);
  const f2 = O.handFacts(cbet(3, "calls"));
  assert.deepEqual(f2.get("Bob").stats.foldCbet, [0, 1]);
  assert.deepEqual(f2.get("Bob").stats.foldTurnCbet, [1, 1]);
  assert.deepEqual(f2.get("Bob").stats.wtsd, [0, 1]);
  const walk = stars(4, ["Ute: folds", "Hal: folds", "Cora: folds", "Hero: folds", "Sam: folds", "Uncalled bet ($0.25) returned to Bob", "Bob collected $0.50 from pot"]);
  assert.equal(O.handFacts(walk).get("Bob").stats.vpip, null);
});

test("limps, river bets and showdowns", () => {
  const f = O.handFacts(limped(5));
  assert.deepEqual(f.get("Ute").stats.limp, [1, 1]);
  assert.deepEqual(f.get("Ute").stats.riverBet, [1, 1]);
  assert.deepEqual(f.get("Ute").stats.riverBetWon, [0, 1]);
  assert.deepEqual(f.get("Hal").stats.wsd, [1, 1]);
  assert.deepEqual(f.get("Hal").stats.foldRiver, [0, 1]);
  assert.deepEqual(f.get("Bob").stats.wtsd, [0, 1]);
});

test("a player across hands: totals, results, hands against you, the type and what to do", () => {
  const hands = [];
  let id = 10;
  // Bob folds to 30 c-bets out of 36 and defends his big blind every time: a player who folds too much after the flop.
  for (let i = 0; i < 30; i++) hands.push(cbet(id++));
  for (let i = 0; i < 6; i++) hands.push(cbet(id++, "calls"));
  for (let i = 0; i < 12; i++) hands.push(threeBetFold(id++));
  const players = O.opponentStats(hands.map((hand) => ({ hand })), { min: 5 });
  const bob = players.find((p) => p.name === "Bob");
  assert.equal(bob.hands, 48);
  assert.deepEqual(bob.foldCbet, [30, 36]);
  assert.equal(bob.withHero.flops, 36);
  assert.equal(bob.withHero.keys.length, 36);
  assert.ok(bob.net < 0);
  const fold = bob.exploits.find((e) => e.id === "foldCbet");
  assert.equal(fold.side, "high");
  assert.match(fold.text, /c-bet most of your range/);
  const cora = players.find((p) => p.name === "Cora");
  assert.deepEqual(cora.fold3bet, [12, 12]);
  assert.ok(cora.exploits.some((e) => e.id === "fold3bet" && e.side === "high"));
  assert.ok(!players.some((p) => p.name === "Hero"));
});

test("player types from the stats", () => {
  const p = (o) => ({ hands: 300, post: { agg: 10, call: 40, fold: 5, check: 30 }, af: 0.25, vpip: [0, 0], pfr: [0, 0], ...o });
  const station = O.classify(p({ vpip: [130, 300], pfr: [20, 300], foldCbet: [5, 40], wtsd: [40, 100], foldRiver: [3, 20] }));
  assert.equal(station.id, "station");
  assert.equal(station.style, "Loose and passive");
  const nit = O.classify(p({ vpip: [36, 300], pfr: [27, 300], foldCbet: [30, 40], fold3bet: [16, 20], post: { agg: 20, call: 10, fold: 20, check: 20 }, af: 2 }));
  assert.equal(nit.id, "nit");
  assert.equal(nit.style, "Very tight");
  const reg = O.classify(p({ vpip: [70, 300], pfr: [58, 300], foldCbet: [18, 40], post: { agg: 25, call: 10, fold: 10, check: 20 }, af: 2.5 }));
  assert.equal(reg.id, null);
  assert.equal(reg.style, "Tight and aggressive");
});

test("notes keep only what's valid", () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  mem.set(O.NOTES, JSON.stringify({ "PokerStars|Bob": { note: "folds a lot", type: "nit" }, "x": { type: "nonsense" }, "y": 3 }));
  const notes = O.loadNotes(storage);
  assert.deepEqual(Object.keys(notes), ["PokerStars|Bob"]);
  assert.equal(notes["PokerStars|Bob"].type, "nit");
  assert.ok(O.saveNotes(notes, storage));
});
