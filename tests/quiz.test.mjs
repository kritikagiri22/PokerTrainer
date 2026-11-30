// Tests for the Daily quiz: finding puzzles in the solved library (web/js/quiz.js), your answers
// and days (web/js/quizlog.js), and missed puzzles going into the Drill's review queue.
//
// Run from the repo root with: node --test "tests/*.test.mjs"

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const WEB = new URL("../web/", import.meta.url);

// The app loads the library with fetch("data/..."); read it from disk instead.
globalThis.fetch = async (url) => {
  try {
    const buf = await readFile(new URL(url, WEB));
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(buf.toString("utf8")),
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    };
  } catch {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};

/** A localStorage in memory. */
function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
globalThis.localStorage = memoryStorage();

const D = await import(new URL("js/data.js", WEB));
const Q = await import(new URL("js/quiz.js", WEB));
const QL = await import(new URL("js/quizlog.js", WEB));
const P = await import(new URL("js/progress.js", WEB));
const { canonicalFlop } = await import(new URL("js/flops.js", WEB));

const index = await D.loadIndex();
const load = (id, flop) => D.loadSolution(id, flop, { keep: false });
const NOON = new Date(2026, 10, 30, 12).getTime();
const DAY = 86400000;

test("a seeded generator gives the same numbers for the same seed", () => {
  const a = Q.seeded("quiz|2026-11-30");
  const b = Q.seeded("quiz|2026-11-30");
  const c = Q.seeded("quiz|2026-12-01");
  const xs = Array.from({ length: 50 }, a);
  assert.deepEqual(Array.from({ length: 50 }, b), xs);
  assert.notDeepEqual(Array.from({ length: 50 }, c), xs);
  assert.ok(xs.every((x) => x >= 0 && x < 1));
});

test("the flops of a day come from the library, each at most once, the same every time", () => {
  const order = Q.flopOrder(index.spots, "2026-11-30", 40);
  assert.equal(order.length, 40);
  assert.deepEqual(Q.flopOrder(index.spots, "2026-11-30", 40).map((x) => `${x.spot.id}|${x.flop}`), order.map((x) => `${x.spot.id}|${x.flop}`));
  const seen = new Set();
  for (const { spot, flop } of order) {
    const canon = canonicalFlop(flop).canon;
    assert.ok(spot.flops.some((f) => f.flop === canon), `${spot.id} ${flop} isn't solved`);
    assert.ok(!seen.has(`${spot.id}|${canon}`), `${spot.id} ${canon} twice`);
    seen.add(`${spot.id}|${canon}`);
  }
  // Common spots come up more, but not only them.
  const spots = new Set(order.map((x) => x.spot.id));
  assert.ok(spots.size >= 6, `${spots.size} spots`);
});

test("every puzzle found is a hand played unlike its hand type and the hands near its equity", async () => {
  let n = 0;
  for (const { spot, flop } of Q.flopOrder(index.spots, "test", 8)) {
    const sol = await load(spot.id, flop);
    for (const p of Q.findPuzzles(sol, spot.id)) {
      n += 1;
      const node = sol.byPath.get(p.path.join(" / "));
      const hands = D.nodeHands(node);
      const hand = hands.find((h) => h.combo === p.combo);
      const play = node.labels.indexOf(p.play);
      const usual = node.labels.indexOf(p.usual);
      assert.ok(play >= 0 && usual >= 0 && play !== usual);
      const o = Q.others(node, flop, p.combo, hands);
      const why = `${spot.id} ${flop} ${p.path.join(" / ")} ${p.combo}`;
      assert.equal(o.cat, p.cat, why);
      assert.ok(hand.strat[play] >= Q.RULES.pure, why);
      assert.ok(o.type.f[usual] >= Q.RULES.typeUsual - 1e-9 && o.type.f[play] <= Q.RULES.typePlay + 1e-9, why);
      assert.ok(o.type.n >= Q.RULES.minType, why);
      assert.ok(o.near.f[usual] >= Q.RULES.nearUsual - 1e-9 && o.near.f[play] <= Q.RULES.nearPlay + 1e-9, why);
      assert.ok(o.near.w >= Q.RULES.minNear, why);
      // Playing it like the others is a real mistake.
      const loss = Math.max(...hand.ev) - hand.ev[usual];
      assert.ok(loss >= Q.RULES.cost * node.pot_bb - 0.01, why);
      assert.notEqual(P.grade(loss, node.pot_bb, hand.strat[usual]).cls, "good", why);
      assert.equal(p.kind, Q.kindOf(node.actions, play, usual, p.cat));
      assert.ok(Q.KINDS[p.kind]);
    }
  }
  assert.ok(n >= 3, `only ${n} puzzles on 8 flops`);
});

test("kinds: a call where the rest fold, a raise with a weak hand, a slowplay, a fold", () => {
  const A = (...types) => types.map((type) => ({ type }));
  assert.equal(Q.kindOf(A("fold", "call", "raise"), 1, 0, "acehigh"), "call");
  assert.equal(Q.kindOf(A("fold", "call", "raise"), 2, 0, "air"), "bluff");
  assert.equal(Q.kindOf(A("fold", "call", "raise"), 2, 1, "strong"), "value");
  assert.equal(Q.kindOf(A("fold", "call", "raise"), 1, 2, "strong"), "slowplay");
  assert.equal(Q.kindOf(A("fold", "call", "raise"), 0, 1, "second"), "fold");
  assert.equal(Q.kindOf(A("check", "bet", "bet"), 0, 1, "weak"), "passive");
  assert.equal(Q.kindOf(A("check", "bet", "bet"), 2, 1, "tpgk"), "size");
});

test("a set is one puzzle per flop, at most two per spot and two of a kind, best first", () => {
  const mk = (spot, flop, kind, score) => ({ spot, flop, kind, score });
  const found = [
    mk("a", "f1", "call", 0.9), mk("a", "f1", "bluff", 0.85), mk("a", "f2", "call", 0.8), mk("a", "f3", "call", 0.7),
    mk("b", "f4", "call", 0.6), mk("b", "f5", "fold", 0.5), mk("c", "f6", "bluff", 0.4), mk("c", "f7", "fold", 0.3),
  ];
  const set = Q.pickSet(found, 5);
  assert.equal(set.length, 5);
  // a/f1 bluff shares a flop, a/f3 would be a third from spot a, b/f4 a third call.
  assert.deepEqual(set.map((p) => p.score), [0.9, 0.8, 0.5, 0.4, 0.3]);
  const flops = set.map((p) => `${p.spot}|${p.flop}`);
  assert.equal(new Set(flops).size, flops.length);
  for (const s of ["a", "b", "c"]) assert.ok(set.filter((p) => p.spot === s).length <= 2);
  for (const k of ["call", "bluff", "fold"]) assert.ok(set.filter((p) => p.kind === k).length <= 2);
  // With too few to choose from, the limits give way.
  assert.equal(Q.pickSet([mk("a", "f1", "call", 1), mk("a", "f2", "call", 0.9), mk("a", "f3", "call", 0.8)], 5).length, 3);
});

test("a day's set comes out the same every time, and the next day's is different", async () => {
  const one = await Q.buildSet(index.spots, "2026-11-30", load);
  const again = await Q.buildSet(index.spots, "2026-11-30", load);
  const next = await Q.buildSet(index.spots, "2026-12-01", load);
  assert.equal(one.length, QL.PER_DAY);
  assert.deepEqual(again, one);
  assert.notDeepEqual(next, one);
  for (const p of one) {
    assert.deepEqual(Object.keys(p).sort(), ["cat", "cls", "combo", "flop", "kind", "lossBb", "path", "play", "spot", "usual"]);
    assert.ok(index.spots.some((s) => s.id === p.spot));
  }
});

test("your answers: today's quiz counts toward its day, extra rounds don't, a new day starts fresh", () => {
  const storage = memoryStorage();
  let state = QL.loadQuiz(storage, NOON);
  assert.equal(state.day, "2026-11-30");
  assert.deepEqual(state.rounds, []);
  const puzzle = (i) => ({ spot: "s", flop: "AsKd2c", path: [], combo: `${i}`, kind: "call", play: "Call", usual: "Fold" });
  assert.equal(QL.addRound(state, [0, 1, 2, 3, 4].map(puzzle)), 0);
  assert.equal(state.rounds[0].seed, "2026-11-30");
  QL.recordAnswer(state, 0, 0, { choice: "Call", grade: "Correct", cls: "good", loss: 0 });
  QL.recordAnswer(state, 0, 1, { choice: "Fold", grade: "Blunder", cls: "bad", loss: 2 });
  QL.recordAnswer(state, 0, 1, { choice: "Call", grade: "Correct", cls: "good", loss: 0 }); // answered already: ignored
  assert.deepEqual(state.days["2026-11-30"], { n: 2, right: 1, of: 5 });
  let st = QL.quizStatus(state, NOON);
  assert.equal(st.started, true);
  assert.equal(st.done, false);
  assert.equal(st.streak, 0);
  QL.recordAnswer(state, 0, 2, { skipped: true });
  QL.recordAnswer(state, 0, 3, { choice: "Call", grade: "Correct", cls: "good", loss: 0 });
  QL.recordAnswer(state, 0, 4, { choice: "Fold", grade: "Mistake", cls: "bad", loss: 1 });
  st = QL.quizStatus(state, NOON);
  assert.deepEqual([st.done, st.answered, st.right, st.skipped, st.streak], [true, 5, 2, 1, 1]);
  // Five more: practice only.
  assert.equal(QL.addRound(state, [5, 6].map(puzzle)), 1);
  assert.equal(state.rounds[1].seed, "2026-11-30|2");
  QL.recordAnswer(state, 1, 0, { choice: "Call", grade: "Correct", cls: "good", loss: 0 });
  assert.deepEqual(state.days["2026-11-30"], { n: 5, right: 2, of: 5 });
  assert.ok(QL.saveQuiz(state, storage));
  // Reloaded the same day: all there. The next day: no rounds, the days kept.
  assert.deepEqual(QL.loadQuiz(storage, NOON + 3600e3), state);
  const tomorrow = QL.loadQuiz(storage, NOON + DAY);
  assert.equal(tomorrow.day, "2026-12-01");
  assert.deepEqual(tomorrow.rounds, []);
  assert.deepEqual(tomorrow.days, state.days);
  // The streak still counts yesterday until today's quiz is done.
  assert.equal(QL.quizStatus(tomorrow, NOON + DAY).streak, 1);
  assert.equal(QL.quizStatus(tomorrow, NOON + 2 * DAY).streak, 0);
  // Broken storage reads as empty.
  assert.deepEqual(QL.loadQuiz({ getItem: () => "{oops" }, NOON).rounds, []);
  assert.deepEqual(QL.loadQuiz(null, NOON).days, {});
});

test("days in a row and the best run", () => {
  const done = { n: 5, right: 3, of: 5 };
  const days = { "2026-11-24": done, "2026-11-25": done, "2026-11-26": done, "2026-11-28": done, "2026-11-29": done, "2026-11-30": { n: 2, right: 2, of: 5 } };
  assert.equal(QL.streak(days, NOON), 2); // the 28th and 29th; today isn't finished
  assert.equal(QL.bestRun(days), 3);
  assert.equal(QL.streak({ ...days, "2026-11-30": done }, NOON), 3);
  assert.equal(QL.streak(days, NOON + 2 * DAY), 0);
  const recent = QL.recentDays(days, NOON, 7);
  assert.equal(recent.length, 7);
  assert.equal(recent.at(-1).day, "2026-11-30");
  assert.deepEqual(recent.map((d) => d.n), [5, 5, 5, 0, 5, 5, 2]);
});

test("a missed puzzle goes into the Drill's review queue without counting as a Drill decision", async () => {
  const drill = await import(new URL("js/drill.js", WEB));
  const key = { id: "flops|btn_vs_bb_srp|AdJc3h|Check/Bet 33%|5d4d", src: "flops", spot: "btn_vs_bb_srp", flop: "AdJc3h", path: ["Check", "Bet 33%"], combo: "5d4d" };
  const before = Date.now();
  const schedule = drill.recordDecision(null, key, false);
  assert.equal(schedule.step, "saved");
  assert.ok(schedule.due >= before + 9 * 60e3);
  const saved = JSON.parse(localStorage.getItem("pokertrainer.drill.v1"));
  assert.deepEqual(saved.log, []);
  assert.equal(saved.mistakes.length, 1);
  assert.equal(saved.mistakes[0].id, key.id);
  assert.equal(saved.mistakes[0].box, 0);
});
