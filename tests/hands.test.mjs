// Tests for reading hand histories (web/js/hhparse.js) and grading them (web/js/hands.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseHands, parseHand, holeString } from "../web/js/hhparse.js";
import * as H from "../web/js/hands.js";
import { leakKey } from "../web/js/progress.js";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
const pack = (id) => JSON.parse(read(`../web/data/preflop/${id}.json`));
const CHARTS = ["100bb", "100bb-rake", "50bb-rake", "200bb-rake"].map((id) => ({ id, pack: pack(id) }));
const RAKE100 = CHARTS[1].pack;

/** A PokerStars cash hand at $0.05/$0.10 from seat lines, posts and action lines. */
function stars({ button = 1, seats, lines, id = "1" }) {
  return [
    `PokerStars Hand #${id}:  Hold'em No Limit ($0.05/$0.10 USD) - 2026/11/12 15:23:45 ET`,
    `Table 'Test' ${seats.length > 6 ? 9 : 6}-max Seat #${button} is the button`,
    ...seats.map((s, i) => `Seat ${i + 1}: ${s} ($10 in chips)`),
    ...lines,
    "*** SUMMARY ***",
    "Total pot $1 | Rake $0.05",
  ].join("\n");
}

test("PokerStars hands: amounts in bb, positions from the button, skipped hands with a reason", () => {
  const { hands, skipped } = parseHands(read("hands/pokerstars.txt"));
  assert.equal(hands.length, 2);
  assert.deepEqual(skipped.map((s) => s.id), ["243868460555", "243868461111"]);
  assert.match(skipped[0].reason, /Tournament/);
  assert.match(skipped[1].reason, /No-Limit/);
  const h = hands[0];
  assert.equal(h.key, "PokerStars|243868457854");
  assert.equal(h.bb, 0.1);
  assert.equal(h.cur, "$");
  assert.equal(h.hero, "Hero");
  assert.equal(h.cards, "AhKd");
  assert.equal(h.players.find((p) => p.name === "coPlayer").stack, 31.2);
  assert.equal(h.players.find((p) => p.name === "hj player").active, false);
  assert.deepEqual(h.board, ["7c", "8d", "2h", "Qs", "3c"]);
  assert.deepEqual(h.actions.find((a) => a.name === "Hero" && a.street === 0), { street: 0, name: "Hero", kind: "raise", amount: 3, to: 3, allin: false });
  assert.equal(h.pot, 10.5);
  assert.equal(h.rake, 0.2);
  assert.equal(h.net, -5);
  assert.equal(new Date(h.t).getDate(), 12);
  // Raises are read as totals: a raise from 1bb to 5bb, then to 13bb.
  const raises = hands[1].actions.filter((a) => a.kind === "raise" && a.street === 1);
  assert.deepEqual(raises.map((a) => [a.amount, a.to]), [[5, 5], [12, 13]]);
  assert.equal(hands[1].net, -7.5);
});

test("GGPoker hands: players not dealt in are sitting out, all-ins and straddles are kept", () => {
  const { hands, skipped } = parseHands(read("hands/ggpoker.txt"));
  assert.equal(skipped.length, 0);
  const [h, straddled] = hands;
  assert.equal(h.site, "GGPoker");
  assert.equal(h.cards, "7h7c");
  assert.ok(h.players.every((p) => p.active));
  const shove = h.actions.at(-2);
  assert.equal(shove.allin, true);
  assert.equal(shove.to, 63.6);
  assert.equal(h.rake, 2.3);
  assert.equal(h.net, -38.6);
  assert.deepEqual(straddled.posts.map((p) => p.kind), ["sb", "bb", "straddle"]);
  assert.equal(straddled.net, 3.5);
  // The same hand twice in one file is read once.
  assert.equal(parseHands(read("hands/ggpoker.txt") + "\n\n" + read("hands/ggpoker.txt")).hands.length, 2);
});

test("hole cards are written the solver's way, the higher card first", () => {
  assert.equal(holeString(["2c", "Ah"]), "Ah2c");
  assert.equal(holeString(["Qd", "Qs"]), "QsQd");
  const h = parseHand(stars({ seats: ["a", "b", "Hero"], lines: ["b: posts small blind $0.05", "Hero: posts big blind $0.10", "*** HOLE CARDS ***", "Dealt to Hero [10h Jc]", "a: folds", "b: folds"] })).hand;
  assert.equal(h.cards, "JcTh");
});

test("seats: short tables leave the early seats empty, full-ring early seats aren't in the chart", () => {
  const five = parseHands(read("hands/pokerstars.txt")).hands[0];
  const p = H.positions(five);
  assert.equal(p.problem, null);
  assert.deepEqual(Object.fromEntries(Object.entries(p.byName).map(([n, x]) => [n, x.pos])), { utgPlayer: "HJ", coPlayer: "CO", Hero: "BTN", villainSB: "SB", villainBB: "BB" });
  const nine = parseHand(stars({
    button: 9,
    seats: ["sb", "bb", "e1", "e2", "e3", "utg", "hj", "co", "Hero"],
    lines: ["sb: posts small blind $0.05", "bb: posts big blind $0.10", "*** HOLE CARDS ***", "Dealt to Hero [As Ks]", "e1: folds", "e2: folds", "e3: folds", "utg: folds", "hj: folds", "co: folds", "Hero: raises $0.15 to $0.25", "sb: folds", "bb: folds"],
  })).hand;
  const q = H.positions(nine);
  assert.deepEqual(["e1", "e2", "e3", "utg", "hj", "co"].map((n) => q.byName[n].chart), [-1, -1, -1, 0, 1, 2]);
  const pre = H.gradePreflop(nine, RAKE100);
  assert.equal(pre.reason, null);
  assert.equal(pre.decisions[0].spot, "BTN first in");
  const hu = parseHand(stars({ seats: ["Hero", "b"], lines: ["Hero: posts small blind $0.05", "b: posts big blind $0.10", "*** HOLE CARDS ***", "Dealt to Hero [As Ks]", "Hero: folds"] })).hand;
  assert.match(H.positions(hu).problem, /Heads-up/);
  assert.match(H.gradePreflop(parseHands(read("hands/ggpoker.txt")).hands[1], RAKE100).reason, /straddle/);
});

test("the chart is picked by stack depth, with rake when the game is raked", () => {
  const h = parseHands(read("hands/pokerstars.txt")).hands[0];
  assert.equal(H.chooseChart(h, CHARTS).id, "100bb-rake");
  const deep = { ...h, players: h.players.map((p) => ({ ...p, stack: 180 })) };
  assert.equal(H.chooseChart(deep, CHARTS).id, "200bb-rake");
  assert.equal(H.chooseChart({ ...h, rake: 0, pot: 10 }, CHARTS).id, "100bb");
  // An unraked hand at a raked stake (no flop, no drop) still gets the raked chart.
  assert.equal(H.chooseChart({ ...h, rake: 0, pot: 10 }, CHARTS, { raked: true }).id, "100bb-rake");
  assert.equal(H.chooseChart(h, CHARTS, { raked: false }).id, "100bb");
});

test("preflop decisions are graded by the EV they lose in the chart", () => {
  const [btn, bb] = parseHands(read("hands/pokerstars.txt")).hands;
  const open = H.gradePreflop(btn, RAKE100);
  assert.equal(open.decisions.length, 1);
  const d = open.decisions[0];
  assert.equal(d.spot, "BTN first in");
  assert.equal(d.cat, "open");
  assert.equal(d.labels[d.chosen], "Raise to 2.5"); // the 3bb open is the chart's 2.5bb open
  assert.equal(d.grade, "Correct");
  assert.deepEqual(open.flop, { history: [0, 0, 0, 1, 0, 1], players: [5, 3], pot: 5.5 });

  const call = H.gradePreflop(bb, RAKE100).decisions[0];
  assert.equal(call.spot, "BB vs BTN open");
  assert.equal(call.labels[call.chosen], "Call 1.5");
  assert.equal(call.labels[call.best], "Fold");
  assert.ok(call.loss > 0.5);
  assert.equal(call.grade, "Blunder");
  assert.equal(call.ok, 0);

  const sb = H.gradePreflop(parseHands(read("hands/ggpoker.txt")).hands[0], RAKE100);
  assert.equal(sb.decisions[0].spot, "SB vs BTN open");
  assert.equal(sb.decisions[0].labels[sb.decisions[0].chosen], "Raise to 10");
  assert.deepEqual(sb.flop.players, [4, 3]);
});

test("a line the chart doesn't have ends the grading, with the reason", () => {
  const limp = parseHand(stars({
    seats: ["btn", "sb", "bb", "Hero", "hj", "co"],
    lines: ["sb: posts small blind $0.05", "bb: posts big blind $0.10", "*** HOLE CARDS ***", "Dealt to Hero [9s 8s]", "Hero: calls $0.10", "hj: folds", "co: folds", "btn: folds", "sb: folds", "bb: checks"],
  })).hand;
  const pre = H.gradePreflop(limp, RAKE100);
  assert.equal(pre.decisions.length, 0);
  assert.match(pre.reason, /UTG limps 1bb, which the chart never does here/);

  // Opening a hand the chart folds, then facing a 3-bet: the chart never gets there with it.
  const trash = parseHand(stars({
    seats: ["btn", "sb", "bb", "Hero", "hj", "co"],
    lines: ["sb: posts small blind $0.05", "bb: posts big blind $0.10", "*** HOLE CARDS ***", "Dealt to Hero [7c 2d]", "Hero: raises $0.15 to $0.25", "hj: folds", "co: folds", "btn: folds", "sb: folds", "bb: raises $0.75 to $1", "Hero: folds"],
  })).hand;
  const t = H.gradePreflop(trash, RAKE100);
  assert.equal(t.decisions.length, 2);
  assert.equal(t.decisions[0].grade, "Blunder");
  assert.equal(t.decisions[1].graded, false);
  assert.match(t.decisions[1].why, /never gets here/);
  assert.equal(t.reason, null);
});

test("the spot to solve after the flop: chart ranges, the hand's pot, stacks and sizes", () => {
  const [btn, bb] = parseHands(read("hands/pokerstars.txt")).hands;
  const s = H.postflopSpot(btn, H.gradePreflop(btn, RAKE100), RAKE100, { exact: true });
  assert.equal(s.board, "7c8d2h");
  assert.equal(s.hero, "ip");
  assert.equal(s.spot.pot_bb, 6.5);
  assert.equal(s.spot.stack_bb, 95.5);
  assert.equal(s.spot.oop, "BB");
  assert.equal(s.spot.bets.river.oop, "75%, 95%"); // the BB's 10bb river bet into 10.5bb
  assert.equal(s.added, false);
  assert.equal(s.tree, "exact");
  // The quick analysis keeps the library's sizes and maps the hand's bets to them.
  const quick = H.postflopSpot(btn, H.gradePreflop(btn, RAKE100), RAKE100);
  assert.equal(quick.tree, "library");
  assert.equal(quick.spot.bets.river.oop, "75%");
  assert.deepEqual(quick.spot.bets.flop, { oop: "", ip: "33%, 75%", raise: "3x" });
  // The 72o the chart folds is added to the BB's range, at a low weight.
  const t = H.postflopSpot(bb, H.gradePreflop(bb, RAKE100), RAKE100, { exact: true });
  assert.ok(t.added);
  assert.ok(t.spot.ranges.oop.startsWith("7h2c:0.05,"));
  assert.equal(t.spot.bets.flop.raise, "2.6x, 3x, 5x");
  assert.equal(t.spot.bets.flop.ip, "18%, 33%, 75%");
  const gg = parseHands(read("hands/ggpoker.txt")).hands;
  assert.equal(H.postflopSpot(gg[0], H.gradePreflop(gg[0], RAKE100), RAKE100).spot.bets.flop.oop, "33%, 66%");
  assert.match(H.postflopSpot(gg[1], H.gradePreflop(gg[1], RAKE100), RAKE100).reason, /straddle/);
});

test("decisions after the flop are graded in the solve, following the hand's cards and sizes", async () => {
  const h = parseHands(read("hands/pokerstars.txt")).hands[0];
  const setup = H.postflopSpot(h, H.gradePreflop(h, RAKE100), RAKE100);
  // A small fake solve: BB checks, BTN bets (33% or 75%), BB calls, then the turn card...
  const calls = [];
  const decision = (player, board, pot, toCall, actions, row) => ({
    type: "decision", player, board, pot_bb: pot, to_call_bb: toCall, actions,
    combos: ["AhKd", "QsQd"], hands: [row, [1, 0.5, 0.5, 1, 1, 0.5]], equity: [0.5, 0.5], ev_bb: [3, 3],
  });
  const tree = (history) => {
    calls.push(history.join(","));
    const key = history.join(",");
    const flopBets = [{ type: "check" }, { type: "bet", to_bb: 2.15, add_bb: 2.15, pct: 33 }, { type: "bet", to_bb: 4.9, add_bb: 4.9, pct: 75 }];
    if (key === "") return decision("oop", "7c8d2h", 6.5, 0, flopBets, [1, 0.3, 0.5, 0.2, 2, 2.1, 1.9]);
    // Hero, in position after the check: 33% is best, the 75% bet loses 0.6bb.
    if (key === "0") return decision("ip", "7c8d2h", 6.5, 0, flopBets, [1, 0.2, 0.7, 0.1, 3, 3.4, 2.8]);
    if (key === "0,1") return decision("oop", "7c8d2h", 8.65, 2.15, [{ type: "fold" }, { type: "call", add_bb: 2.15 }], [1, 0.4, 0.6, 0, 0, 0]);
    if (key === "0,1,1") return { type: "chance", board: "7c8d2h", pot_bb: 10.8 };
    return { type: "terminal", board: "7c8d2h" };
  };
  const r = await H.walkPostflop(h, setup, async (hist) => tree(hist));
  assert.equal(r.decisions.length, 1);
  const d = r.decisions[0];
  assert.equal(d.labels[d.chosen], "Bet 2.15bb (33%)"); // the hand's 2bb bet is the tree's 33%
  assert.equal(d.grade, "Correct");
  assert.equal(d.type, "checked");
  assert.deepEqual(d.line, ["BB Check"]);
  assert.equal(d.node.combos.length, 2);
  // The turn card is played by its id, then the tree ends where the fake does.
  assert.ok(calls.includes(`0,1,1,${H.cardId("Qs")}`));
  assert.match(r.reason, /ended before/);
});

test("graded decisions read like the Drill's log for the Progress tab", () => {
  const [btn, bb] = parseHands(read("hands/pokerstars.txt")).hands;
  const rows = [btn, bb].map((hand) => ({ hand, pre: H.gradePreflop(hand, RAKE100), post: null }));
  const entries = H.decisionEntries(rows);
  assert.equal(entries.length, 2);
  assert.deepEqual(leakKey(entries[1]), { id: "pre|vsopen|5", label: "Facing an open, BB" });
  const sum = H.handSummary(bb, rows[1].pre, { decisions: [{ graded: true, loss: 1, ok: 0, g: 2 }] });
  assert.equal(sum.pos, "BB");
  assert.equal(sum.decisions, 2);
  assert.equal(sum.mistakes, 2);
  assert.ok(Math.abs(sum.loss - (rows[1].pre.decisions[0].loss + 1)) < 1e-9);
  assert.equal(sum.worst, 3);
});

test("the library's bet tree follows the stack-to-pot ratio", () => {
  assert.deepEqual(H.bandBets(1.8, true).flop, { oop: "33%", ip: "33%", raise: "a" });
  assert.equal(H.bandBets(4.5, false).flop.ip, "33%, 66%");
  assert.equal(H.bandBets(4.5, false).flop.oop, "");
  assert.equal(H.bandBets(16, true).flop.oop, "33%, 75%");
  assert.equal(H.bandBets(16, true).turn.ip, "66%");
  assert.equal(H.bandBets(35, true).turn.ip, "66%, 150%");
  assert.equal(H.bandBets(35, true).river.oop, "75%, 150%");
});
