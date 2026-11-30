// Live session mode: logging hands at a live table and turning them into hand histories.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as L from "../web/js/live.js";
import { parseHands } from "../web/js/hhparse.js";
import * as H from "../web/js/hands.js";
import * as B from "../web/js/bankroll.js";
import { opponentStats } from "../web/js/opponents.js";

const pack = JSON.parse(readFileSync(new URL("../web/data/preflop/100bb.json", import.meta.url)));
const session = L.newSession({ sb: 1, bb: 2, cur: "$", buyin: 200, venue: "Test Casino", seats: 9, t: new Date(2026, 10, 30, 20, 0).getTime() });
const POS = Object.fromEntries(L.seatNames(9).map((n, i) => [n, i]));

/** Plays a list of [position, kind, to?] steps on a fresh log. */
function play(log, steps) {
  let cur = log;
  for (const [pos, kind, to] of steps) cur = L.act(cur, { p: POS[pos], kind, to });
  return cur;
}

function parsed(log, opts = {}) {
  const text = L.handText(log, { session: session.id, venue: session.venue, ...opts });
  const { hands, skipped } = parseHands(text);
  assert.equal(skipped.length, 0, `skipped: ${JSON.stringify(skipped)}\n${text}`);
  assert.equal(hands.length, 1);
  return { hand: hands[0], text };
}

test("seat names for every table size", () => {
  assert.deepEqual(L.seatNames(9), ["UTG", "UTG+1", "UTG+2", "LJ", "HJ", "CO", "BTN", "SB", "BB"]);
  assert.deepEqual(L.seatNames(6), ["UTG", "HJ", "CO", "BTN", "SB", "BB"]);
  assert.deepEqual(L.seatNames(5), ["HJ", "CO", "BTN", "SB", "BB"]);
  assert.deepEqual(L.seatNames(2), ["BTN", "BB"]);
  assert.equal(L.seatNames(10).length, 10);
  // The last six seats are the six-max chart's.
  assert.equal(L.chartSeatOf(9, POS.LJ), 0);
  assert.equal(L.chartSeatOf(9, POS.BTN), 3);
  assert.equal(L.chartSeatOf(9, POS.UTG), null);
});

test("a 3-bet pot that ends on the flop becomes a hand history the Hands tab reads", () => {
  let log = L.newLog(session, { hero: POS.BTN, cards: "AhQs", t: session.t + 60000 });
  log = L.foldTo(log, POS.CO);
  assert.equal(L.replay(log).toAct, POS.CO);
  log = play(log, [["CO", "raise", 6], ["BTN", "raise", 20]]);
  log = L.restFold(log); // SB and BB fold, CO is to act again
  assert.equal(L.replay(log).toAct, POS.CO);
  log = play(log, [["CO", "call"]]);
  const st = L.replay(log);
  assert.equal(st.needBoard, 3);
  assert.deepEqual(L.options(log), []);
  for (const c of ["Ks", "7d", "2c"]) log = L.addBoard(log, c);
  assert.equal(L.replay(log).toAct, POS.CO); // out of position first
  log = play(log, [["CO", "check"], ["BTN", "bet", 15], ["CO", "fold"]]);
  assert.ok(L.ready(log).ok);
  const pay = L.payout(log);
  assert.equal(pay.pot, 43); // 20 + 20 + 1 + 2, the 15 came back
  assert.deepEqual(pay.uncalled, { p: POS.BTN, amount: 15 });
  assert.equal(pay.net[POS.BTN], 23);

  const { hand } = parsed(log);
  assert.equal(hand.site, "Live");
  assert.equal(hand.session, session.id);
  assert.equal(hand.cards, "AhQs");
  assert.equal(hand.bb, 2);
  assert.equal(hand.net, 11.5); // $23 at $1/$2
  assert.deepEqual(hand.board, ["Ks", "7d", "2c"]);
  assert.equal(H.heroPos(hand), "BTN");
  assert.equal(hand.anon.length, 8);
  // Graded against the chart like an imported hand.
  const pre = H.gradePreflop(hand, pack);
  assert.equal(pre.reason, null);
  assert.equal(pre.decisions.length, 1);
  assert.equal(pre.decisions[0].graded, true);
  assert.equal(pre.flop.players.length, 2);
  const setup = H.postflopSpot(hand, pre, pack);
  assert.equal(setup.reason, undefined);
  assert.equal(setup.board, "Ks7d2c");
  assert.equal(setup.spot.pot_bb, 21.5);
});

test("an all-in before the river runs the board out and pays the side pot", () => {
  let log = L.newLog(session, { hero: POS.SB, cards: "KhKd", heroStack: 300, othersStack: 100 });
  log.stacks.p8 = 150; // the BB has $150
  log = L.foldTo(log, POS.BTN);
  log = play(log, [["BTN", "raise", 6], ["SB", "raise", 24], ["BB", "raise", 150], ["BTN", "call"], ["SB", "call"]]);
  const st = L.replay(log);
  assert.equal(st.over, true);
  assert.equal(st.showdown, true);
  assert.equal(st.needBoard, 5);
  assert.ok(!L.ready(log).ok);
  for (const c of ["2s", "7h", "9c", "Td", "3s"]) log = L.addBoard(log, c);
  log = { ...log, shown: { [POS.BB]: "AsAc", [POS.BTN]: "QsQh" } };
  const win = L.showdownWinners(log);
  assert.deepEqual(win.winners, [POS.BB]);
  const pay = L.payout(log);
  // The BTN had $100: a main pot of 3 x 100 and a side pot of 2 x 50, all to the aces.
  assert.equal(pay.pot, 400);
  assert.equal(pay.net[POS.BB], 250);
  assert.equal(pay.net[POS.SB], -150);
  const { hand } = parsed(log);
  assert.equal(hand.net, -75);
  assert.equal(hand.shown.BB, "AsAc");
  assert.equal(hand.board.length, 5);
});

test("you can name who won when their cards weren't shown, and split pots", () => {
  let log = L.newLog(session, { hero: POS.BB, cards: "9s8s" });
  log = L.foldTo(log, POS.HJ);
  log = play(log, [["HJ", "raise", 5]]);
  log = L.restFold(log);
  log = play(log, [["BB", "call"]]);
  for (const c of ["9h", "8d", "2c"]) log = L.addBoard(log, c);
  log = play(log, [["BB", "check"], ["HJ", "bet", 6], ["BB", "call"]]);
  log = L.addBoard(log, "Kd");
  log = play(log, [["BB", "check"], ["HJ", "check"]]);
  log = L.addBoard(log, "4h");
  log = play(log, [["BB", "bet", 15], ["HJ", "call"]]);
  assert.equal(L.ready(log).why, "Who won at showdown?");
  const won = { ...log, result: { winners: [POS.BB] } };
  assert.equal(L.payout(won).net[POS.BB], 27); // 5 + 6 + 15 from the HJ, 1 from the SB
  const split = { ...log, result: { winners: [POS.BB, POS.HJ] } };
  assert.equal(L.payout(split).net[POS.BB], 0.5);
  const { hand } = parsed(won);
  assert.equal(hand.net, 13.5);
});

test("rake comes out of pots that see a flop, not the ones that end before it", () => {
  const raked = { ...session, rake: { rate: 0.1, cap: 5, drop: 1 } };
  let log = { ...L.newLog(raked, { hero: POS.CO, cards: "AsKs" }), rake: raked.rake };
  log = L.foldTo(log, POS.CO);
  log = play(log, [["CO", "raise", 6]]);
  log = L.restFold(log);
  assert.equal(L.payout(log).rake, 0);
  let log2 = { ...L.newLog(raked, { hero: POS.CO, cards: "AsKs" }), rake: raked.rake };
  log2 = L.foldTo(log2, POS.CO);
  log2 = play(log2, [["CO", "raise", 6], ["BTN", "call"]]);
  log2 = L.restFold(log2);
  for (const c of ["Ac", "7d", "2h"]) log2 = L.addBoard(log2, c);
  log2 = play(log2, [["CO", "bet", 8], ["BTN", "fold"]]);
  const pay = L.payout(log2);
  assert.equal(pay.rake, 2.5); // 10% of the $15 pot plus the $1 drop
  const { hand } = parsed(log2);
  assert.equal(hand.rake, 1.25);
});

test("illegal taps are refused and undo walks back", () => {
  let log = L.newLog(session, { hero: POS.BTN, cards: "7c7d" });
  assert.throws(() => L.act(log, { p: POS.CO, kind: "fold" }), /turn/);
  log = L.foldTo(log, POS.BTN);
  assert.throws(() => L.act(log, { kind: "check" }), /can't check/);
  log = L.act(log, { kind: "raise", to: 5 });
  log = L.restFold(log);
  assert.equal(L.replay(log).over, true);
  const back = L.undo(log);
  assert.equal(L.replay(back).toAct, POS.BB);
  // Undo takes back a board card before the action that came before it.
  let flop = L.newLog(session, { hero: POS.BB, cards: "7c7d" });
  flop = L.foldTo(flop, POS.BTN);
  flop = play(flop, [["BTN", "raise", 5]]);
  flop = L.restFold(flop);
  flop = play(flop, [["BB", "call"]]);
  flop = L.addBoard(L.addBoard(flop, "Ah"), "Kh");
  assert.equal(L.undo(flop).board.length, 1);
  assert.equal(L.undo(L.undo(L.undo(flop))).actions.length, flop.actions.length - 1);
  assert.throws(() => L.addBoard(flop, "7c"), /already/);
});

test("size buttons: opens in big blinds, 3-bets in times the raise, bets in shares of the pot", () => {
  let log = L.newLog(session, { hero: POS.BTN, cards: "AhAd" });
  log = L.foldTo(log, POS.CO);
  const opens = L.sizeChoices(log);
  assert.deepEqual(opens.slice(0, 3).map((o) => o.to), [4, 5, 6]);
  assert.ok(opens.at(-1).allin);
  log = play(log, [["CO", "raise", 6]]);
  assert.deepEqual(L.sizeChoices(log).slice(0, 2).map((o) => o.to), [18, 21]);
  log = play(log, [["BTN", "call"]]);
  log = L.restFold(log);
  for (const c of ["Qs", "9h", "4d"]) log = L.addBoard(log, c);
  log = play(log, [["CO", "check"]]);
  const bets = L.sizeChoices(log);
  assert.equal(bets.find((b) => b.label === "50%").to, 8); // half of a $15 pot, in $1 chips
});

test("a straddle: UTG posts it and acts last before the flop", () => {
  const s = { ...session, straddle: 4 };
  let log = L.newLog(s, { hero: POS.UTG, cards: "JhJs" });
  const st = L.replay(log);
  assert.equal(st.toAct, POS["UTG+1"]);
  assert.equal(st.bet, 4);
  assert.equal(L.options(log).find((o) => o.kind === "raise").min, 8); // twice the straddle
  log = L.foldTo(log, POS.CO);
  log = play(log, [["CO", "raise", 12]]);
  log = L.restFold(log);
  assert.equal(L.replay(log).toAct, POS.UTG);
  log = play(log, [["UTG", "call"]]);
  for (const c of ["2h", "5d", "9s"]) log = L.addBoard(log, c);
  log = play(log, [["UTG", "check"], ["CO", "bet", 10], ["UTG", "fold"]]);
  const { hand } = parsed(log);
  assert.ok(hand.posts.some((p) => p.kind === "straddle" && p.name === "Hero"));
  assert.equal(hand.net, -6);
});

test("named players show up in Opponents and the rest don't", () => {
  let log = L.newLog(session, { hero: POS.BB, cards: "Ac5c" });
  log = { ...log, names: { [POS.BTN]: "Cap guy" } };
  log = L.foldTo(log, POS.BTN);
  log = play(log, [["BTN", "raise", 5]]);
  log = L.restFold(log);
  log = play(log, [["BB", "fold"]]);
  const { hand } = parsed(log);
  const players = opponentStats([{ hand }]);
  assert.deepEqual(players.map((p) => p.name), ["Cap guy"]);
});

test("a finished session goes to the Bankroll with its logged hands attached", () => {
  let log = L.newLog(session, { hero: POS.CO, cards: "QdQc", t: session.t + 3600000 });
  log = L.foldTo(log, POS.CO);
  log = play(log, [["CO", "raise", 6]]);
  log = L.restFold(log);
  const { hand } = parsed(log);
  const s2 = L.addBuyin({ ...session, stack: 150 }, 100, session.t + 1800000);
  assert.equal(L.boughtIn(s2), 300);
  assert.equal(L.sessionNet(s2), -50);
  const logged = B.cleanSession(L.toBankroll(s2, { cashout: 410, hands: 80, end: session.t + 4 * 3600000 }));
  assert.equal(logged.venue, "live");
  assert.equal(logged.mins, 240);
  const data = { ...B.emptyData(), sessions: [logged] };
  const row = { hand, pre: H.gradePreflop(hand, pack), post: null };
  row.sum = H.handSummary(hand, row.pre, null);
  // Live hands make no session of their own: they're part of the logged one.
  assert.equal(B.handSessions([row]).length, 0);
  const [s] = B.allSessions(data, [], [row]);
  assert.equal(s.money, 110);
  assert.equal(s.logged, 1);
  assert.equal(s.graded, 1);
});

test("the session store keeps the active session and drops junk", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(L.loadLive(storage).active, null);
  L.saveLive({ active: session, draft: null, prefs: { seats: 9 } }, storage);
  assert.equal(L.loadLive(storage).active.id, session.id);
  storage.setItem(L.STORE, "{nope");
  assert.equal(L.loadLive(storage).active, null);
});
