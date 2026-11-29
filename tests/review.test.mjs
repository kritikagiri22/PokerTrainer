// Tests for the spaced repetition of the Drill's mistakes (web/js/review.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as R from "../web/js/review.js";

const MIN = 60e3;
const DAY = 864e5;
const T0 = new Date(2026, 10, 20, 9, 0).getTime();

test("a mistake comes back after 10 minutes, then 1, 3, 7, 16 and 35 days, then it's learned", () => {
  const m = R.fresh({ id: "a", src: "preflop" }, T0);
  assert.equal(m.box, 0);
  assert.equal(m.due, T0 + 10 * MIN);
  let now = m.due;
  const waits = [];
  for (;;) {
    const step = R.answer(m, true, now);
    if (step === "learned") break;
    assert.equal(step, "up");
    waits.push((m.due - now) / DAY);
    now = m.due;
  }
  assert.deepEqual(waits, [1, 3, 7, 16, 35]);
  assert.equal(m.reps, 6);
});

test("a wrong answer starts it over; a right one too early keeps its box", () => {
  const m = R.fresh({ id: "a", src: "flops" }, T0);
  assert.equal(R.answer(m, true, T0 + 10 * MIN), "up");
  assert.equal(m.box, 1);
  const due = m.due;
  assert.equal(R.answer(m, true, T0 + 10 * MIN + 2 * 36e5), "early", "two hours into a one-day wait");
  assert.equal(m.box, 1);
  assert.equal(m.due, due);
  assert.equal(R.answer(m, true, due - 6 * 36e5), "up", "more than half the wait has passed");
  assert.equal(m.box, 2);
  assert.equal(R.answer(m, false, due), "down");
  assert.equal(m.box, 0);
  assert.equal(m.lapses, 1);
  assert.equal(m.due, due + 10 * MIN);
});

test("mistakes saved before spaced repetition are due at once", () => {
  const old = { id: "b", src: "live" };
  assert.equal(R.dueAt(old), 0);
  assert.deepEqual(R.due([old], T0), [old]);
  assert.equal(R.answer(old, true, T0), "up");
  assert.equal(old.box, 1);
  assert.equal(old.due, T0 + DAY);
});

test("due and upcoming, in order", () => {
  const list = [{ id: "x", due: T0 + 5 }, { id: "y", due: T0 - 100 }, { id: "z", due: T0 - 5 }, { id: "w", due: T0 + 1 }];
  assert.deepEqual(R.due(list, T0).map((m) => m.id), ["y", "z"]);
  assert.deepEqual(R.upcoming(list, T0).map((m) => m.id), ["w", "x"]);
});

test("when the next review is, in words", () => {
  assert.equal(R.whenText(T0 - 1, T0), "now");
  assert.equal(R.whenText(T0 + 30e3, T0), "in 1 minute");
  assert.equal(R.whenText(T0 + 10 * MIN, T0), "in 10 minutes");
  assert.equal(R.whenText(T0 + 3 * 36e5, T0), "in 3 hours");
  assert.equal(R.whenText(T0 + DAY, T0), "tomorrow");
  assert.equal(R.whenText(T0 + 7 * DAY, T0), "in 7 days");
});

test("the queue per source: due now, within a day and a week, learned", () => {
  const list = [
    { id: 1, src: "preflop", due: T0 - 1 },
    { id: 2, src: "preflop", due: T0 + 2 * 36e5 },
    { id: 3, src: "hands", due: T0 + 3 * DAY },
    { id: 4, src: "hands", due: T0 + 30 * DAY },
  ];
  const s = R.summary(list, { preflop: 2, flops: 1 }, T0);
  assert.deepEqual(s.all, { due: 1, today: 2, week: 3, scheduled: 4, learned: 3 });
  assert.deepEqual(s.preflop, { due: 1, today: 2, week: 2, scheduled: 2, learned: 2 });
  assert.deepEqual(s.hands, { due: 0, today: 0, week: 1, scheduled: 2, learned: 0 });
  assert.deepEqual(s.flops, { due: 0, today: 0, week: 0, scheduled: 0, learned: 1 });
  assert.deepEqual(R.forecast(list, T0, 5), [2, 0, 0, 1, 0]);
});

test("the Drill's store is read for the queue, and a broken one reads as empty", () => {
  const store = (v) => ({ getItem: () => v });
  assert.deepEqual(R.loadReviews(store("{nope")), { mistakes: [], learned: {} });
  assert.deepEqual(R.loadReviews(store(JSON.stringify({ mistakes: [{ id: 1 }], learned: { hands: 2 } }))), { mistakes: [{ id: 1 }], learned: { hands: 2 } });
});
