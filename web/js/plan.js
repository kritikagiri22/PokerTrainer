// Study plan: a week of practice built from your leaks. It picks the situations that cost you the
// most (in your imported hands first, then in the Drill), gives each study day a set of drills
// on them plus the mistakes due for review, counts what you've done from the Drill's log, and at
// the end of the week checks each situation against where you started.
//
// No DOM here: planview.js draws it.

import * as P from "./progress.js";

export const STORE = "pokertrainer.plan.v1";
export const DAY = 86400000;
/** Decisions a minute in the Drill, about 30 seconds each with a look at the grade. */
export const PACE = 2;
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const DEFAULT_SETTINGS = { days: [true, true, true, true, true, false, false], minutes: 30, focus: 3 };
/** Decisions in a situation before the check compares it with where you started. */
export const CHECK_MIN = 15;
/** Correct share at which a situation counts as learned. */
export const SOLID = 0.85;
const DRILL_DAYS = 30;
const HAND_DAYS = 90;

/**
 * Situations everyone should have down in 6-max cash games, for when there isn't enough of your
 * own play to go on: the most common spots, by how often they come up.
 */
export const STARTER = [
  ["pre|vsopen|5", "The big blind defends against more opens than any other seat."],
  ["pre|open|3", "The button opens more hands than any other seat."],
  ["post|flop|first", "C-betting as the preflop raiser is the most common flop decision."],
  ["post|flop|bet", "Facing a c-bet comes up in most pots you call before the flop."],
  ["pre|vs3b|3", "Facing a 3-bet after a button open decides a lot of big pots."],
  ["post|turn|bet", "Facing a turn barrel is where calling too much costs the most."],
  ["post|river|bet", "River calls and folds are the biggest single decisions you make."],
];

/** A log entry with nothing but the situation of a leak id (progress.js leakKey). */
export function situationOf(id) {
  const [kind, a, b, vs] = id.split("|");
  return kind === "pre" ? { src: "preflop", cat: a, seat: +b } : { street: a, type: b, ...(vs ? { vs } : {}) };
}

/** "Facing an open, BB" for a leak id. */
export function leakLabel(id, name) {
  return P.leakKey(situationOf(id), name).label;
}

/** The street of a leak id: preflop, flop, turn or river. */
export const leakStreet = (id) => (id.startsWith("pre|") ? "preflop" : id.split("|")[1]);

const stats = (list) => {
  const t = P.summarize(list);
  return { n: t.n, acc: t.n ? t.ok / t.n : null, lossEach: t.n ? t.loss / t.n : null, loss: t.loss };
};

const round = (x, d = 3) => (x == null ? null : +x.toFixed(d));

/**
 * Situations to work on, costliest first: {id, label, street, score, hands, drill, reason}. Your
 * imported hands count in full (they are real money); Drill decisions count half. A situation
 * needs 3 graded decisions in your hands or 8 in the Drill.
 */
export function candidates({ drill = [], hands = [], now = Date.now(), name } = {}) {
  const map = new Map();
  const take = (entries, side, days) => {
    const from = now - days * DAY;
    for (const r of P.leakTable(entries.filter((e) => e.t >= from && !e.rv), name)) {
      const c = map.get(r.id) || { id: r.id, label: r.label, street: r.street, hands: null, drill: null };
      c[side] = { n: r.n, acc: r.ok / r.n, loss: r.loss, lossEach: r.loss / r.n, trend: r.trend.kind };
      map.set(r.id, c);
    }
  };
  take(hands, "hands", HAND_DAYS);
  take(drill, "drill", DRILL_DAYS);
  const out = [];
  for (const c of map.values()) {
    const fromHands = c.hands && c.hands.n >= 3 ? c.hands.loss : 0;
    const fromDrill = c.drill && c.drill.n >= 8 ? c.drill.loss / 2 : 0;
    c.score = fromHands + fromDrill;
    if (c.score <= 0.001) continue;
    c.reason = reasonOf(c);
    out.push(c);
  }
  return out.sort((a, b) => b.score - a.score);
}

const pct = (x) => `${Math.round(x * 100)}%`;

function reasonOf(c) {
  const parts = [];
  if (c.hands && c.hands.n >= 3) parts.push(`your hands lost ${c.hands.loss.toFixed(2)}bb here in ${c.hands.n} decisions (${pct(c.hands.acc)} correct)`);
  if (c.drill && c.drill.n >= 8) {
    const t = c.drill.trend === "worse" ? ", and getting worse" : c.drill.trend === "better" ? ", though getting better" : "";
    parts.push(`in the Drill you get ${pct(c.drill.acc)} right, losing ${c.drill.lossEach.toFixed(2)}bb a decision${t}`);
  }
  const s = parts.join("; ");
  return s[0].toUpperCase() + s.slice(1) + ".";
}

/**
 * The situations for a week: those in `keep` (carried over from last week) first, then the
 * costliest candidates, then core spots from STARTER until there are `count`.
 */
export function pickFocus(cands, { count = 3, keep = [], drop = [], name } = {}) {
  const out = [];
  const has = (id) => out.some((f) => f.id === id) || drop.includes(id);
  for (const id of keep) {
    if (out.length >= count || has(id)) continue;
    const c = cands.find((x) => x.id === id);
    out.push({ id, label: leakLabel(id, name), reason: c?.reason || "Carried over from last week: not learned yet.", carried: true });
  }
  for (const c of cands) {
    if (out.length >= count) break;
    if (!has(c.id)) out.push({ id: c.id, label: c.label, reason: c.reason });
  }
  for (const [id, why] of STARTER) {
    if (out.length >= count) break;
    if (!has(id)) out.push({ id, label: leakLabel(id, name), reason: `${why} A core spot to drill until it's automatic.`, starter: true });
  }
  return out;
}

/** Your Drill numbers in a situation over the 30 days before the plan's first day. */
export function baselineOf(id, drill, now = Date.now(), name) {
  const to = P.dayStart(now);
  const from = to - DRILL_DAYS * DAY;
  const s = stats(drill.filter((e) => e.t >= from && e.t < to && !e.rv && P.hasSituation(e) && P.leakKey(e, name).id === id));
  return { n: s.n, acc: round(s.acc), lossEach: round(s.lossEach) };
}

/** Where to read up on a situation: a tab of the app, and what to look at there. */
export function studyOf(id) {
  const street = leakStreet(id);
  if (street === "preflop") {
    return { view: "pfsolver", text: "Look over the chart for this spot in the Preflop solver: which hands play, and which mix." };
  }
  if (id.split("|")[3]) return { view: "solver", text: "Solve a spot against this player type in the Postflop solver and compare the exploit with GTO." };
  if (street === "flop") return { view: "simplify", text: "Read the simple rules for this decision in Simplify: what to bet, and on which textures." };
  return { view: "study", text: "Open a spot in the Library and step to the turn and river: look at which hands bet, call and fold." };
}

/**
 * A week's plan from today: each study day (settings.days, Monday first) gets the mistakes due
 * for review, a set of drills on one of the focus situations in turn, and the first time a
 * situation comes up, something to read; the last study day ends with the progress check.
 * `due[i]` is how many saved mistakes come due on day i (review.js forecast).
 */
export function makePlan({ focus, settings = DEFAULT_SETTINGS, due = [], now = Date.now(), drill = [], name }) {
  const start = P.dayStart(now);
  const budget = Math.max(10, Math.round(settings.minutes * PACE));
  const days = [];
  let k = 0;
  const seen = new Set();
  let carried = 0;
  for (let i = 0; i < 7; i++) {
    const t = P.dayStart(start + i * DAY + DAY / 2);
    const weekday = (new Date(t).getDay() + 6) % 7;
    carried += due[i] || 0;
    if (!settings.days[weekday]) {
      days.push({ t, rest: true, tasks: [] });
      continue;
    }
    const tasks = [];
    let left = budget;
    if (carried > 0) {
      const target = Math.min(carried, Math.round(budget / 2));
      tasks.push({ id: `${i}-review`, kind: "review", target });
      left -= target;
      carried -= target;
    }
    if (focus.length) {
      const f = focus[k++ % focus.length];
      if (!seen.has(f.id)) {
        seen.add(f.id);
        tasks.push({ id: `${i}-study`, kind: "study", leak: f.id, ...studyOf(f.id) });
      }
      tasks.push({ id: `${i}-drill`, kind: "drill", leak: f.id, target: Math.max(10, Math.round(left / 5) * 5) });
    }
    days.push({ t, tasks });
  }
  const last = days.findLastIndex((d) => !d.rest);
  if (last >= 0) days[last].tasks.push({ id: `${last}-check`, kind: "check" });
  return {
    v: 1, created: now, start, end: start + 7 * DAY, minutes: settings.minutes,
    focus: focus.map((f) => ({ ...f, baseline: baselineOf(f.id, drill, now, name) })),
    days, ticks: {},
  };
}

/** The decisions in the log that count toward a task. */
function taskEntries(task, day, drill, name) {
  const from = day.t;
  const to = from + DAY;
  const inDay = drill.filter((e) => e.t >= from && e.t < to);
  if (task.kind === "review") return inDay.filter((e) => e.rv);
  if (task.kind === "drill") return inDay.filter((e) => !e.rv && P.hasSituation(e) && P.leakKey(e, name).id === task.leak);
  return [];
}

/**
 * How far a task has got: {count, target, done}. Drills and reviews count from the log of the
 * day; reading and the check are ticked by hand (any task can be).
 */
export function taskProgress(plan, day, task, drill, name) {
  const ticked = !!plan.ticks?.[task.id];
  if (task.kind === "study" || task.kind === "check") return { count: ticked ? 1 : 0, target: 1, done: ticked };
  const count = taskEntries(task, day, drill, name).length;
  return { count, target: task.target, done: ticked || count >= task.target };
}

/** The whole week so far: {decisions, target, tasks, done, studyDays, daysDone}. */
export function weekProgress(plan, drill, name, now = Date.now()) {
  const out = { decisions: 0, target: 0, tasks: 0, done: 0, studyDays: 0, daysDone: 0, daysPast: 0 };
  for (const day of plan.days) {
    if (day.rest) continue;
    out.studyDays += 1;
    if (day.t + DAY <= now) out.daysPast += 1;
    let all = true;
    for (const task of day.tasks) {
      const p = taskProgress(plan, day, task, drill, name);
      out.tasks += 1;
      if (p.done) out.done += 1;
      else all = false;
      if (task.kind === "drill" || task.kind === "review") {
        out.target += p.target;
        out.decisions += Math.min(p.count, p.target);
      }
    }
    if (all && day.tasks.length) out.daysDone += 1;
  }
  return out;
}

/**
 * The progress check: each focus situation, your Drill numbers since the plan started against
 * the baseline, and a verdict. `hands` (your imported hands since the start) adds the table's
 * numbers when there are any.
 *
 * Verdicts: "practice" (fewer than CHECK_MIN decisions), "learned" (SOLID correct or better),
 * "better", "steady" or "worse" (5 points of accuracy, or a quarter of the EV per decision).
 */
export function checkPlan(plan, drill, hands = [], name, now = Date.now()) {
  return plan.focus.map((f) => {
    const match = (e) => e.t >= plan.start && e.t < Math.min(now, plan.end) + 1 && !e.rv && P.hasSituation(e) && P.leakKey(e, name).id === f.id;
    const s = stats(drill.filter(match));
    const h = stats(hands.filter(match));
    const base = f.baseline || { n: 0 };
    let verdict;
    if (s.n < CHECK_MIN) verdict = "practice";
    else if (s.acc >= SOLID) verdict = "learned";
    else if (base.n >= 8 && (s.acc - base.acc >= 0.05 || s.lossEach <= base.lossEach * 0.75)) verdict = "better";
    else if (base.n >= 8 && (base.acc - s.acc >= 0.05 || s.lossEach >= base.lossEach * 1.33)) verdict = "worse";
    else verdict = "steady";
    return {
      id: f.id, label: f.label, base,
      now: { n: s.n, acc: round(s.acc), lossEach: round(s.lossEach) },
      table: h.n ? { n: h.n, acc: round(h.acc), lossEach: round(h.lossEach) } : null,
      verdict,
    };
  });
}

export const VERDICTS = {
  practice: ["Not enough practice yet", `Drill it at least ${CHECK_MIN} times to see where you stand.`],
  learned: ["Learned", "You get it right often enough to move on. It leaves next week's plan, and the Drill's review keeps it fresh."],
  better: ["Getting better", "Keep it in next week's plan to make it stick."],
  steady: ["About the same", "Stays in the plan. Read the solver's reasons in the coach after each mistake."],
  worse: ["Worse than before", "Stays in the plan. Slow down: read the coach's reasons before the next hand."],
};

/**
 * Next week's focus: what isn't learned stays (at most count - 1, so there is always room for
 * something new when there is a new leak), the rest from the costliest leaks.
 */
export function nextFocus(plan, check, cands, { count = 3, name } = {}) {
  const keep = check.filter((c) => c.verdict !== "learned").map((c) => c.id).slice(0, Math.max(1, count - 1));
  const drop = check.filter((c) => c.verdict === "learned").map((c) => c.id);
  const fresh = cands.filter((c) => !keep.includes(c.id) && !drop.includes(c.id));
  if (!fresh.length) return pickFocus(cands, { count, keep: check.filter((c) => c.verdict !== "learned").map((c) => c.id), drop, name });
  return pickFocus(cands, { count, keep, drop, name });
}

/** A short record of a finished week, for the history list. */
export function weekRecord(plan, check, progress) {
  return {
    start: plan.start, end: plan.end,
    decisions: progress.decisions, target: progress.target, daysDone: progress.daysDone, studyDays: progress.studyDays,
    focus: check.map((c) => ({ label: c.label, verdict: c.verdict, n: c.now.n, acc: c.now.acc, base: c.base.acc })),
  };
}

/** The stored plan, settings and history. */
export function loadPlanStore(storage = globalThis.localStorage) {
  try {
    const s = JSON.parse(storage?.getItem(STORE) || "null");
    if (s) return { settings: { ...DEFAULT_SETTINGS, ...s.settings }, plan: s.plan || null, history: Array.isArray(s.history) ? s.history : [] };
  } catch {}
  return { settings: { ...DEFAULT_SETTINGS }, plan: null, history: [] };
}

export function savePlanStore(store, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE, JSON.stringify(store));
  } catch {}
}
