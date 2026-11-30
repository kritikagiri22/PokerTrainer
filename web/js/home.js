// The home screen: what to study today (from your study plan), your costliest leak, the mistakes
// due for review and how your week is going. Pure logic, no DOM: homeview.js draws it.

import * as P from "./progress.js";
import * as PL from "./plan.js";
import * as R from "./review.js";

const DAY = 86400000;

/**
 * Today's part of the study plan:
 *   {kind: "none"} no plan yet; {kind: "over"} the plan's week has ended;
 *   {kind: "rest", next} a rest day (next: the next study day's start, or null);
 *   {kind: "tasks", day, tasks: [{task, progress}], done} a study day and how far it's got.
 */
export function todayOfPlan(plan, drill, name, now = Date.now()) {
  if (!plan) return { kind: "none" };
  if (now >= plan.end) return { kind: "over" };
  const day = plan.days.find((d) => now >= d.t && now < d.t + DAY);
  if (!day) return { kind: "none" };
  if (day.rest) {
    const next = plan.days.find((d) => d.t > day.t && !d.rest);
    return { kind: "rest", next: next ? next.t : null };
  }
  const tasks = day.tasks.map((task) => ({ task, progress: PL.taskProgress(plan, day, task, drill, name) }));
  return { kind: "tasks", day, tasks, done: tasks.every((t) => t.progress.done) };
}

/** The Drill source with the most mistakes due, for a review (the first source when none are). */
export function reviewSource(mistakes, learned, now = Date.now()) {
  const s = R.summary(mistakes, learned, now);
  return P.SOURCES.map(([k]) => k).filter((k) => s[k]?.due).sort((a, b) => s[b].due - s[a].due)[0] || P.SOURCES[0][0];
}

/**
 * Your costliest situation, from your imported hands and the Drill (plan.js candidates), with
 * where to read up on it; a core spot of 6-max cash games when there's too little to go on.
 */
export function topLeak({ drill = [], hands = [], now = Date.now(), name } = {}) {
  const c = PL.candidates({ drill, hands, now, name })[0];
  if (c) return { id: c.id, label: c.label, reason: c.reason, street: c.street, study: PL.studyOf(c.id), starter: false };
  const [id, why] = PL.STARTER[0];
  return { id, label: PL.leakLabel(id, name), reason: why, street: PL.leakStreet(id), study: PL.studyOf(id), starter: true };
}

/** Days in a row with at least one decision, up to today (or yesterday, if today has none yet). */
export function streak(log, daily = {}, now = Date.now()) {
  const days = new Set(log.map((e) => P.dayKey(e.t)));
  for (const key of Object.keys(daily)) days.add(key.split("|")[0]);
  let t = P.dayStart(now);
  if (!days.has(P.dayKey(t))) t = P.dayStart(t - DAY / 2);
  let n = 0;
  while (days.has(P.dayKey(t))) {
    n += 1;
    t = P.dayStart(t - DAY / 2);
  }
  return n;
}

/** Your last 7 days in the Drill, and the 7 before: {n, acc, lossEach, prev: {n, acc}}. */
export function week(log, daily = {}, now = Date.now()) {
  const { from, to, prev } = P.rangeBounds("7d", now);
  const cur = P.rates(P.windowTotals(log, daily, { from, to }));
  const before = P.rates(P.windowTotals(log, daily, prev));
  return { ...cur, prev: { n: before.n, acc: before.acc } };
}

/**
 * Everything the home screen shows. `hands` is the graded decisions of your imported hands
 * (hands.js decisionEntries), `handCount` how many hands you have.
 */
export function homeModel({ drill = { log: [], daily: {} }, planStore = null, reviews = { mistakes: [], learned: {} }, hands = [], handCount = 0, live = null, now = Date.now(), name } = {}) {
  const log = drill.log || [];
  const plan = planStore?.plan || null;
  return {
    today: todayOfPlan(plan, log, name, now),
    leak: topLeak({ drill: log, hands, now, name }),
    due: R.due(reviews.mistakes || [], now).length,
    reviewSource: reviewSource(reviews.mistakes || [], reviews.learned || {}, now),
    week: week(log, drill.daily || {}, now),
    streak: streak(log, drill.daily || {}, now),
    live: live?.active ? { since: live.active.t, venue: live.active.venue || "", bb: live.active.bb, cur: live.active.cur || "" } : null,
    handCount,
  };
}

/**
 * The live session that's running, if one is: {active} as live.js loadLive keeps it, read here
 * without loading the Live tab's code.
 */
export function loadLiveSession(storage = globalThis.localStorage) {
  try {
    const d = JSON.parse(storage?.getItem("pokertrainer.live.v1") || "null"); // live.js STORE
    const a = d?.active;
    return { active: a && typeof a === "object" && a.bb > 0 && Array.isArray(a.buyins) ? a : null };
  } catch {
    return { active: null };
  }
}

/** "Good morning", "Good afternoon" or "Good evening", by the hour. */
export function greeting(now = Date.now()) {
  const h = new Date(now).getHours();
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
