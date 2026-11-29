// Spaced repetition for the Drill's saved mistakes. A decision you get wrong is saved with a
// box and a due time. It comes back 10 minutes later; each time you answer it right it moves up
// a box and comes back after a longer wait (1, 3, 7, 16 and then 35 days), and after the last
// box it's learned and leaves the queue. A wrong answer puts it back in the first box.
//
// A review answered right long before it's due (in the first half of its wait) keeps its box,
// so reviewing early can't rush a mistake through the boxes.
//
// Mistakes are the Drill's `mistakes` list in localStorage: each is the question's key ({id,
// src, ...}) plus {box, due, added, reps, lapses}. Mistakes saved before this have no box and
// are due at once.

export const RELEARN_MINUTES = 10;
export const DAYS = [1, 3, 7, 16, 35];
const MINUTE = 60e3;
const DAY = 864e5;
const STORE = "pokertrainer.drill.v1";

/** How long a mistake in `box` waits before it's due again, in ms. */
export function wait(box) {
  return box <= 0 ? RELEARN_MINUTES * MINUTE : DAYS[Math.min(box, DAYS.length) - 1] * DAY;
}

/** A mistake you just made: the question's key, due in 10 minutes. */
export function fresh(key, now) {
  return { ...key, box: 0, due: now + wait(0), added: now, reps: 0, lapses: 0 };
}

/** When a mistake is due (one saved before spaced repetition is due at once). */
export const dueAt = (m) => m.due ?? 0;

/**
 * Records a review of `m` (changed in place). Returns "learned" when it has passed the last box,
 * "early" when it was answered right too early to move up, otherwise "up" or "down".
 */
export function answer(m, right, now) {
  m.box ??= 0;
  m.reps = (m.reps || 0) + 1;
  m.last = now;
  if (!right) {
    m.box = 0;
    m.lapses = (m.lapses || 0) + 1;
    m.due = now + wait(0);
    return "down";
  }
  if (now < dueAt(m) - wait(m.box) / 2) return "early";
  m.box += 1;
  if (m.box > DAYS.length) return "learned";
  m.due = now + wait(m.box);
  return "up";
}

/** The mistakes due now, the most overdue first. */
export function due(list, now) {
  return list.filter((m) => dueAt(m) <= now).sort((a, b) => dueAt(a) - dueAt(b));
}

/** The mistakes not due yet, the soonest first. */
export function upcoming(list, now) {
  return list.filter((m) => dueAt(m) > now).sort((a, b) => dueAt(a) - dueAt(b));
}

/** "in 8 minutes", "in 3 hours", "tomorrow", "in 5 days": when `t` comes, from `now`. */
export function whenText(t, now) {
  const ms = t - now;
  if (ms <= 0) return "now";
  const min = Math.ceil(ms / MINUTE);
  if (min < 60) return `in ${min} minute${min === 1 ? "" : "s"}`;
  const hours = Math.round(ms / 36e5);
  if (hours < 24) return `in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(ms / DAY);
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

/**
 * Per source and in total: {due, today, week, scheduled, learned}. `today` and `week` count the
 * mistakes due within a day and within 7 days (including those due now).
 */
export function summary(mistakes, learned, now) {
  const out = { all: { due: 0, today: 0, week: 0, scheduled: 0, learned: 0 } };
  const row = (src) => (out[src] ??= { due: 0, today: 0, week: 0, scheduled: 0, learned: 0 });
  for (const m of mistakes) {
    const t = dueAt(m);
    for (const r of [row(m.src), out.all]) {
      r.scheduled += 1;
      if (t <= now) r.due += 1;
      if (t <= now + DAY) r.today += 1;
      if (t <= now + 7 * DAY) r.week += 1;
    }
  }
  for (const [src, n] of Object.entries(learned || {})) {
    row(src).learned += n;
    out.all.learned += n;
  }
  return out;
}

/** How many mistakes come due on each of the next `days` days (day 0 includes those due now). */
export function forecast(mistakes, now, days = 14) {
  const out = new Array(days).fill(0);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  for (const m of mistakes) {
    const i = Math.max(0, Math.floor((dueAt(m) - start.getTime()) / DAY));
    if (i < days) out[i] += 1;
  }
  return out;
}

/** The Drill's saved mistakes and learned counts, read from localStorage. */
export function loadReviews(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage?.getItem(STORE) || "null");
    if (saved) return { mistakes: Array.isArray(saved.mistakes) ? saved.mistakes : [], learned: saved.learned || {} };
  } catch {}
  return { mistakes: [], learned: {} };
}
