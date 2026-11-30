// Tests for the app's tabs and groups (web/js/nav.js) and the Home tab's numbers (web/js/home.js).
//
// Run from the repo root with: node --test "tests/*.test.mjs"

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const WEB = new URL("../web/", import.meta.url);
const N = await import(new URL("js/nav.js", WEB));
const H = await import(new URL("js/home.js", WEB));
const PL = await import(new URL("js/plan.js", WEB));

const DAY = 86400000;
const MONDAY = new Date(2026, 10, 30, 12).getTime();

test("every tab is in exactly one group, and every group's tabs exist", () => {
  const seen = new Map();
  for (const g of N.GROUPS) {
    assert.ok(g.views.length, g.id);
    for (const v of g.views) {
      assert.ok(N.VIEWS[v], `${g.id} lists ${v}, which isn't a tab`);
      assert.ok(!seen.has(v), `${v} is in ${seen.get(v)} and ${g.id}`);
      seen.set(v, g.id);
    }
  }
  assert.deepEqual([...seen.keys()].sort(), Object.keys(N.VIEWS).sort(), "a tab in no group can't be reached");
  assert.equal(N.GROUPS[0].id, "home");
  const labels = N.GROUPS.map((g) => g.label);
  assert.equal(new Set(labels).size, labels.length);
  for (const g of N.GROUPS) {
    const tabLabels = g.views.map((v) => N.VIEWS[v].label);
    assert.equal(new Set(tabLabels).size, tabLabels.length, `two tabs in ${g.id} share a label`);
  }
  for (const [id, v] of Object.entries(N.VIEWS)) assert.ok(v.label && v.name && v.desc.length > 20, id);
});

test("app.js starts every tab", () => {
  const app = readFileSync(new URL("js/app.js", WEB), "utf8");
  for (const id of Object.keys(N.VIEWS)) {
    if (id === "drill") continue; // the fallback at the end of start()
    assert.match(app, new RegExp(`name === "${id}"`), `start() has no case for ${id}`);
  }
});

test("addresses name tabs, old names still work, and anything else is Home", () => {
  assert.equal(N.viewFromHash("#drill"), "drill");
  assert.equal(N.viewFromHash("#/bankroll"), "bankroll");
  assert.equal(N.viewFromHash("plan"), "plan");
  assert.equal(N.viewFromHash("#Study"), "study");
  assert.equal(N.viewFromHash("#trainer"), "drill");
  assert.equal(N.viewFromHash("#preflop"), "drill");
  assert.equal(N.viewFromHash("#nothing"), null);
  assert.equal(N.viewFromHash(""), null);
  assert.equal(N.startView({ hash: "" }), "home");
  assert.equal(N.startView({ hash: "#hands" }), "hands");
  assert.equal(N.startView({ hash: "#bogus", last: "plan" }), "plan");
});

test("a group opens the tab you used last in it, else its first", () => {
  assert.equal(N.groupTarget("study"), "study");
  assert.equal(N.groupTarget("study", { study: "reports" }), "reports");
  assert.equal(N.groupTarget("study", { study: "drill" }), "study", "a tab from another group is ignored");
  assert.equal(N.groupTarget("nope"), "home");
  assert.equal(N.groupOf("solver").id, "solve");
  assert.equal(N.groupOf("unknown").id, "home");
  assert.equal(N.titleOf("home"), "PokerTrainer");
  assert.equal(N.titleOf("solver"), "Postflop solver · PokerTrainer");
});

/** n Drill decisions in a situation, `ok` of them right. */
function entries(id, n, ok, { t = MONDAY - DAY, loss = 0.5, step = 60000 } = {}) {
  const sit = PL.situationOf(id);
  return Array.from({ length: n }, (_, i) => ({
    t: t + i * step, src: sit.cat !== undefined ? "preflop" : "flops", ...sit, ok: i < ok ? 1 : 0, loss: i < ok ? 0 : loss, lp: 1, g: i < ok ? 0 : 2,
  }));
}

test("today's study comes from the plan's day, with each task's progress", () => {
  const plan = PL.makePlan({ focus: [{ id: "post|flop|bet", label: "Flop, facing a bet" }], settings: { days: [true, true, true, true, true, true, true], minutes: 30, focus: 1 }, now: MONDAY });
  const today = H.todayOfPlan(plan, entries("post|flop|bet", 12, 6, { t: MONDAY - 3600000 }), undefined, MONDAY);
  assert.equal(today.kind, "tasks");
  const drill = today.tasks.find((t) => t.task.kind === "drill");
  assert.equal(drill.progress.count, 12);
  assert.ok(!today.done);
  assert.equal(H.todayOfPlan(null, [], undefined, MONDAY).kind, "none");
  assert.equal(H.todayOfPlan(plan, [], undefined, MONDAY + 8 * DAY).kind, "over");
  const weekdays = PL.makePlan({ focus: [{ id: "post|flop|bet", label: "x" }], settings: { days: [true, true, true, true, true, false, false], minutes: 30, focus: 1 }, now: MONDAY });
  const saturday = H.todayOfPlan(weekdays, [], undefined, MONDAY + 5 * DAY);
  assert.equal(saturday.kind, "rest");
  assert.equal(saturday.next, null, "no study day left in the week");
});

test("the top leak is your costliest situation, or a core spot with too little play", () => {
  const drill = [...entries("post|river|bet", 20, 5, { loss: 2 }), ...entries("pre|open|3", 20, 15)];
  const leak = H.topLeak({ drill, now: MONDAY });
  assert.equal(leak.id, "post|river|bet");
  assert.equal(leak.starter, false);
  assert.equal(leak.study.view, "study");
  const none = H.topLeak({ now: MONDAY });
  assert.equal(none.starter, true);
  assert.equal(none.id, PL.STARTER[0][0]);
});

test("the streak counts days in a row up to today or yesterday", () => {
  const day = (k) => ({ t: MONDAY - k * DAY, src: "flops", ok: 1, loss: 0 });
  assert.equal(H.streak([day(0), day(1), day(2), day(4)], {}, MONDAY), 3);
  assert.equal(H.streak([day(1), day(2)], {}, MONDAY), 2, "today isn't over yet");
  assert.equal(H.streak([day(2)], {}, MONDAY), 0);
  const d3 = new Date(MONDAY - 3 * DAY);
  const key = `${d3.getFullYear()}-${String(d3.getMonth() + 1).padStart(2, "0")}-${String(d3.getDate()).padStart(2, "0")}|flops`;
  assert.equal(H.streak([day(0), day(1), day(2)], { [key]: { n: 4 } }, MONDAY), 4, "archived days count");
});

test("the home model puts it all together", () => {
  const drill = { log: entries("post|flop|bet", 30, 20, { t: MONDAY - 2 * DAY }), daily: {} };
  const reviews = { mistakes: [{ id: "x", src: "flops", due: MONDAY - 1000 }, { id: "y", src: "preflop", due: MONDAY + DAY }], learned: {} };
  const live = { active: { t: MONDAY - 3600000, venue: "Aria", bb: 5, cur: "$", buyins: [] } };
  const m = H.homeModel({ drill, reviews, live, handCount: 12, now: MONDAY });
  assert.equal(m.today.kind, "none");
  assert.equal(m.due, 1);
  assert.equal(m.reviewSource, "flops");
  assert.equal(m.week.n, 30);
  assert.ok(Math.abs(m.week.acc - 20 / 30) < 1e-9);
  assert.equal(m.live.venue, "Aria");
  assert.equal(m.handCount, 12);
  assert.equal(m.leak.id, "post|flop|bet");
  assert.match(H.greeting(new Date(2026, 10, 30, 9).getTime()), /morning/);
  assert.match(H.greeting(new Date(2026, 10, 30, 21).getTime()), /evening/);
});

test("app.js loads each tab's code when the tab first opens", () => {
  const app = readFileSync(new URL("js/app.js", WEB), "utf8");
  // Only nav.js is imported up front: everything else waits for its tab.
  const imports = [...app.matchAll(/^import .* from "(.+)";$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["./nav.js"]);
  for (const v of Object.keys(N.VIEWS)) assert.match(app, new RegExp(`\\b${v}: \\(\\) => import\\("\\./[a-z]+\\.js"\\)`), `${v} has no code to load`);
});

test("Home reads a running live session without the Live tab's code", async () => {
  const store = (v) => ({ getItem: () => (v === undefined ? null : JSON.stringify(v)) });
  const active = { t: MONDAY, bb: 2, cur: "$", venue: "Rivers", buyins: [{ t: MONDAY, amount: 200 }], hands: [] };
  assert.deepEqual(H.loadLiveSession(store({ active, done: [] })), { active });
  assert.deepEqual(H.loadLiveSession(store(undefined)), { active: null });
  assert.deepEqual(H.loadLiveSession(store({ active: { bb: 0, buyins: [] } })), { active: null });
  assert.deepEqual(H.loadLiveSession({ getItem: () => "{not json" }), { active: null });
  assert.deepEqual(H.loadLiveSession(null), { active: null });
  assert.equal(H.homeModel({ live: H.loadLiveSession(store({ active })), now: MONDAY }).live.venue, "Rivers");
  // Home and the Live tab agree on whether a session is running.
  const L = await import(new URL("js/live.js", WEB));
  for (const d of [{ active }, { active: { bb: 0, buyins: [] } }, { active: { bb: 2 } }, { active: "x" }, {}, "x", null]) {
    assert.equal(!!H.loadLiveSession(store(d)).active, !!L.loadLive(store(d)).active, JSON.stringify(d));
  }
});
