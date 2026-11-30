// Your Daily quiz: today's sets of puzzles, your answers and the days you've done it, kept in
// localStorage. Small, so Home can show how today's quiz is going without the quiz's code.
//
// Stored as {day, rounds: [{seed, puzzles, answers}], days: {"2026-11-30": {n, right}}}. Round 0
// is the day's quiz; more rounds are extra practice and don't count toward the days. An answer is
// {choice (action label), grade, cls, loss} or {skipped: true} when the library no longer has the
// puzzle's hand there.

import { dayKey, dayStart } from "./progress.js";

export const STORE = "pokertrainer.quiz.v1";
export const PER_DAY = 5;
const DAY = 86400000;

const empty = (now) => ({ day: dayKey(now), rounds: [], days: {} });

/** The saved quiz, moved on to today's date (a new day starts with no rounds). */
export function loadQuiz(storage = globalThis.localStorage, now = Date.now()) {
  let saved = null;
  try {
    saved = JSON.parse(storage?.getItem(STORE) || "null");
  } catch {}
  const state = saved && typeof saved === "object" ? { ...empty(now), ...saved } : empty(now);
  if (!Array.isArray(state.rounds)) state.rounds = [];
  if (!state.days || typeof state.days !== "object") state.days = {};
  return onDay(state, now);
}

export function saveQuiz(state, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/** The quiz on the day of `now`: unchanged on the same day, otherwise with no rounds. */
export function onDay(state, now = Date.now()) {
  const day = dayKey(now);
  return state.day === day ? state : { ...state, day, rounds: [] };
}

/** The seed of round `r` of a day: the day itself for the day's quiz, then "<day>|2" and on. */
export const seedOf = (day, r) => (r === 0 ? day : `${day}|${r + 1}`);

/** Adds a round of puzzles to the day. Returns its index. */
export function addRound(state, puzzles) {
  state.rounds.push({ seed: seedOf(state.day, state.rounds.length), puzzles, answers: puzzles.map(() => null) });
  return state.rounds.length - 1;
}

/** Records the answer to puzzle `i` of round `r`. The day's quiz (round 0) also counts toward its day. */
export function recordAnswer(state, r, i, answer) {
  const round = state.rounds[r];
  if (!round || round.answers[i]) return;
  round.answers[i] = answer;
  if (r === 0) {
    const done = round.answers.filter((a) => a && !a.skipped);
    state.days[state.day] = { n: round.answers.filter(Boolean).length, right: done.filter((a) => a.cls === "good").length, of: round.puzzles.length };
  }
}

/** Whether a day's quiz was finished: every puzzle answered (or skipped). */
const finished = (d) => !!d && d.n >= (d.of || PER_DAY);

/** Days in a row with the quiz finished, up to today (or yesterday, if today's isn't finished yet). */
export function streak(days, now = Date.now()) {
  let t = dayStart(now);
  if (!finished(days[dayKey(t)])) t = dayStart(t - DAY / 2);
  let n = 0;
  while (finished(days[dayKey(t)])) {
    n += 1;
    t = dayStart(t - DAY / 2);
  }
  return n;
}

/**
 * How today's quiz is going: {total, answered, right, done, started, streak, best}. `best` is the
 * longest run of days so far.
 */
export function quizStatus(state, now = Date.now()) {
  const round = state.rounds[0];
  const answers = round?.answers || [];
  const answered = answers.filter(Boolean).length;
  const total = round?.puzzles.length || PER_DAY;
  return {
    total,
    answered,
    right: answers.filter((a) => a && !a.skipped && a.cls === "good").length,
    skipped: answers.filter((a) => a?.skipped).length,
    started: answered > 0,
    done: !!round && answered >= total,
    streak: streak(state.days, now),
    best: bestRun(state.days),
  };
}

/** The longest run of days in a row with the quiz finished. */
export function bestRun(days) {
  const keys = Object.keys(days).filter((k) => finished(days[k])).sort();
  let best = 0;
  let run = 0;
  let prev = null;
  for (const k of keys) {
    const t = new Date(`${k}T12:00:00`).getTime();
    run = prev !== null && Math.round((t - prev) / DAY) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = t;
  }
  return best;
}

/** The last `n` days, oldest first: [{day, n, right, of}] with nulls for days without the quiz. */
export function recentDays(days, now = Date.now(), n = 14) {
  const out = [];
  let t = dayStart(now);
  for (let i = 0; i < n; i++) {
    const key = dayKey(t);
    out.unshift(days[key] ? { day: key, ...days[key] } : { day: key, n: 0, right: 0, of: 0 });
    t = dayStart(t - DAY / 2);
  }
  return out;
}
