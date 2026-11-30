// Tests for the study plan (web/js/plan.js): picking the situations to work on, laying out the
// week, counting what's done from the Drill's log, and the progress check.
//
// Run from the repo root with: node --test "tests/*.test.mjs"

import { test } from "node:test";
import assert from "node:assert/strict";

const WEB = new URL("../web/", import.meta.url);
const PL = await import(new URL("js/plan.js", WEB));
const P = await import(new URL("js/progress.js", WEB));

const DAY = PL.DAY;
// A Monday at noon, local time.
const MONDAY = new Date(2026, 10, 30, 12).getTime();

/** n log entries in a situation, `ok` of them right, each losing `loss` when wrong. */
function entries(id, n, ok, { t = MONDAY - DAY, loss = 0.5, src = "flops", rv = false, step = 60000 } = {}) {
  const sit = PL.situationOf(id);
  return Array.from({ length: n }, (_, i) => ({
    t: t + i * step, src: sit.cat !== undefined ? "preflop" : src, ...sit, ok: i < ok ? 1 : 0, loss: i < ok ? 0 : loss, lp: 1, g: i < ok ? 0 : 2,
    ...(rv ? { rv: 1 } : {}),
  }));
}

test("leak ids turn back into the situations progress.js names", () => {
  for (const id of ["pre|vsopen|5", "pre|open|3", "post|flop|first", "post|river|bet", "post|turn|raise|station"]) {
    assert.equal(P.leakKey(PL.situationOf(id)).id, id);
  }
  assert.equal(PL.leakLabel("pre|vsopen|5"), "Facing an open, BB");
  assert.equal(PL.leakLabel("post|flop|bet"), "Flop, facing a bet");
  assert.equal(PL.leakStreet("pre|open|3"), "preflop");
  assert.equal(PL.leakStreet("post|turn|bet"), "turn");
  for (const [id] of PL.STARTER) assert.ok(PL.leakLabel(id).length > 4, id);
});

test("your hands count more than the Drill, and thin or old samples don't count", () => {
  const drill = [
    ...entries("post|flop|bet", 20, 10, { loss: 0.4 }), // 4bb in the Drill: counts 2
    ...entries("post|river|bet", 5, 0, { loss: 5 }), // too few Drill decisions
    ...entries("pre|open|3", 30, 0, { loss: 1, t: MONDAY - 60 * DAY }), // too old for the Drill
    ...entries("post|turn|bet", 20, 0, { loss: 1, rv: true }), // reviews don't count
  ];
  const hands = [...entries("pre|vsopen|5", 6, 3, { loss: 1, src: "hands" })]; // 3bb at the table
  const c = PL.candidates({ drill, hands, now: MONDAY });
  assert.deepEqual(c.map((x) => x.id), ["pre|vsopen|5", "post|flop|bet"]);
  assert.ok(Math.abs(c[0].score - 3) < 1e-9 && Math.abs(c[1].score - 2) < 1e-9);
  assert.match(c[0].reason, /your hands lost 3.00bb/i);
  assert.match(c[1].reason, /in the Drill you get 50% right/i);
});

test("the focus keeps last week's, then the costliest, then core spots", () => {
  const cands = PL.candidates({ drill: entries("post|flop|bet", 20, 10), now: MONDAY });
  const f = PL.pickFocus(cands, { count: 3, keep: ["post|river|bet"] });
  assert.deepEqual(f.map((x) => x.id), ["post|river|bet", "post|flop|bet", "pre|vsopen|5"]);
  assert.ok(f[0].carried && !f[1].starter && f[2].starter);
  const none = PL.pickFocus([], { count: 2, drop: ["pre|vsopen|5"] });
  assert.deepEqual(none.map((x) => x.id), ["pre|open|3", "post|flop|first"], "a dropped spot isn't picked again");
});

test("the week has drills on study days only, reviews when mistakes are due, and a check at the end", () => {
  const focus = PL.pickFocus([], { count: 2 });
  const settings = { days: [true, false, true, false, true, false, false], minutes: 30, focus: 2 };
  const plan = PL.makePlan({ focus, settings, due: [4, 0, 50, 0, 0, 0, 0], now: MONDAY });
  assert.equal(plan.days.length, 7);
  assert.equal(plan.start, P.dayStart(MONDAY));
  const study = plan.days.filter((d) => !d.rest);
  assert.equal(study.length, 3, "Monday, Wednesday and Friday");
  assert.deepEqual(study.map((d) => new Date(d.t).getDay()), [1, 3, 5]);
  // Monday: 4 reviews, then 60 - 4 = 56, rounded to 55 decisions on the first focus.
  const mon = study[0].tasks;
  assert.deepEqual(mon.map((t) => t.kind), ["review", "study", "drill"]);
  assert.equal(mon[0].target, 4);
  assert.equal(mon[2].leak, focus[0].id);
  assert.equal(mon[2].target, 55);
  // Wednesday: reviews are capped at half the day; the rest carry over to Friday.
  const wed = study[1].tasks;
  assert.equal(wed[0].target, 30);
  assert.equal(wed.find((t) => t.kind === "drill").leak, focus[1].id);
  const fri = study[2].tasks;
  assert.equal(fri[0].kind, "review");
  assert.equal(fri[0].target, 20, "the 20 left over from Wednesday");
  assert.ok(!fri.some((t) => t.kind === "study"), "each situation gets reading once");
  assert.equal(fri.at(-1).kind, "check");
  assert.equal(plan.focus[0].baseline.n, 0);
  const ids = plan.days.flatMap((d) => d.tasks.map((t) => t.id));
  assert.equal(new Set(ids).size, ids.length, "task ids are unique");
});

test("drills count from the day's log in the right situation", () => {
  const focus = PL.pickFocus([], { count: 1 });
  const plan = PL.makePlan({ focus, settings: { ...PL.DEFAULT_SETTINGS, minutes: 15 }, now: MONDAY });
  const day = plan.days[0];
  const task = day.tasks.find((t) => t.kind === "drill");
  assert.equal(task.target, 30);
  const log = [
    ...entries(task.leak, 12, 10, { t: day.t + 3600000 }),
    ...entries(task.leak, 5, 5, { t: day.t - 3600000 }), // the day before
    ...entries("post|river|bet", 9, 9, { t: day.t + 3600000 }), // another situation
    ...entries(task.leak, 4, 4, { t: day.t + 7200000, rv: true }), // reviews
  ];
  assert.deepEqual(PL.taskProgress(plan, day, task, log), { count: 12, target: 30, done: false });
  const review = { id: "x", kind: "review", target: 3 };
  assert.equal(PL.taskProgress(plan, day, review, log).done, true);
  plan.ticks[task.id] = true;
  assert.equal(PL.taskProgress(plan, day, task, log).done, true, "a tick marks it done");
  const w = PL.weekProgress(plan, log);
  assert.ok(w.decisions >= 12 && w.target > 0 && w.studyDays === 5);
});

test("the check compares the week with the 30 days before", () => {
  const ids = ["post|flop|bet", "post|turn|bet", "pre|vsopen|5", "post|river|bet", "pre|open|3"];
  const before = [
    ...entries(ids[0], 20, 10, { t: MONDAY - 5 * DAY }),
    ...entries(ids[1], 20, 14, { t: MONDAY - 5 * DAY }),
    ...entries(ids[2], 20, 12, { t: MONDAY - 5 * DAY }),
    ...entries(ids[4], 20, 12, { t: MONDAY - 5 * DAY }),
  ];
  const focus = ids.map((id) => ({ id, label: PL.leakLabel(id), reason: "" }));
  const plan = PL.makePlan({ focus, now: MONDAY, drill: before });
  assert.deepEqual(plan.focus[0].baseline, { n: 20, acc: 0.5, lossEach: 0.25 });
  const week = [
    ...entries(ids[0], 20, 14, { t: MONDAY + DAY }), // 50% to 70%: better
    ...entries(ids[1], 20, 10, { t: MONDAY + DAY }), // 70% to 50%: worse
    ...entries(ids[2], 20, 18, { t: MONDAY + DAY }), // 90%: learned
    ...entries(ids[3], 5, 5, { t: MONDAY + DAY }), // too few
    ...entries(ids[4], 20, 12, { t: MONDAY + DAY }), // the same
  ];
  const check = PL.checkPlan(plan, [...before, ...week], [], undefined, MONDAY + 3 * DAY);
  assert.deepEqual(check.map((c) => c.verdict), ["better", "worse", "learned", "practice", "steady"]);
  assert.equal(check[0].now.acc, 0.7);
  for (const c of check) assert.ok(PL.VERDICTS[c.verdict]);
  // Next week: the learned one leaves, the rest stay (up to count - 1), and a new leak joins.
  const cands = PL.candidates({ drill: entries("post|flop|raise", 20, 2, { t: MONDAY + 2 * DAY }), now: MONDAY + 7 * DAY });
  const next = PL.nextFocus(plan, check, cands, { count: 3 });
  assert.equal(next.length, 3);
  assert.ok(!next.some((f) => f.id === ids[2]), "the learned situation leaves");
  assert.equal(next[0].id, ids[0]);
  assert.ok(next.some((f) => f.id === "post|flop|raise"), "the new leak joins");
  const rec = PL.weekRecord(plan, check, PL.weekProgress(plan, week));
  assert.equal(rec.focus.length, 5);
});

test("the plan store survives bad data", () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.equal(PL.loadPlanStore(storage).plan, null);
  mem.set(PL.STORE, "{not json");
  assert.deepEqual(PL.loadPlanStore(storage).settings, PL.DEFAULT_SETTINGS);
  const store = PL.loadPlanStore(storage);
  store.settings.minutes = 45;
  PL.savePlanStore(store, storage);
  assert.equal(PL.loadPlanStore(storage).settings.minutes, 45);
});
