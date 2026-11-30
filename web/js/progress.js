// Progress: turns the Drill's decision log into accuracy and EV-loss numbers over time, by
// situation, street and seat, so you can see where you leak and whether it's getting better.
//
// The Drill keeps its last LOG_MAX decisions in localStorage (pokertrainer.drill.v1, `log`);
// decisions that fall off the end are folded into daily totals (`daily`), so the long-term
// trend survives even when the breakdowns only cover the recent log.
//
// Log entries: {t, src, loss (bb), ok (0/1), lp (% of the pot lost), g (grade index), spot,
//   pos ("oop"/"ip", postflop)} plus the situation: {cat, seat} preflop, {street, type, vs}
//   postflop. Older entries may lack lp, g, spot and pos.

export const STORE = "pokertrainer.drill.v1";
export const GRADES = ["Correct", "Small mistake", "Mistake", "Blunder"];
export const SOURCES = [["preflop", "Preflop drills"], ["flops", "Flop drills"], ["live", "Your solve"], ["hands", "Your hands"], ["play", "Played hands"]];
export const SOURCE_NAME = Object.fromEntries(SOURCES);
export const PF_CATS = [
  ["open", "Opens"],
  ["vsopen", "Facing an open"],
  ["squeeze", "Squeeze spots"],
  ["vs3b", "Facing a 3-bet"],
  ["vs4b", "Facing a 4-bet or more"],
];
export const PF_CAT = Object.fromEntries(PF_CATS);
export const POST_TYPES = { first: "first to act", checked: "checked to you", bet: "facing a bet", raise: "facing a raise" };
export const SEATS = ["UTG", "HJ", "CO", "BTN", "SB", "BB"];
const STREET_ORDER = ["preflop", "flop", "turn", "river"];
const DAY = 86400000;

const cap = (s) => s[0].toUpperCase() + s.slice(1);

/**
 * Grades a decision by the EV it gives up, as a share of the pot. Playing an action the solver
 * takes at least a fifth of the time counts as correct: mixed actions are worth the same.
 */
export function grade(lossBb, potBb, freq) {
  const lossPct = potBb > 0 ? (lossBb / potBb) * 100 : 0;
  if (freq >= 0.2 || lossBb <= Math.max(0.02, potBb * 0.005)) return { label: "Correct", cls: "good" };
  if (lossPct <= 3) return { label: "Small mistake", cls: "ok" };
  if (lossPct <= 10) return { label: "Mistake", cls: "bad" };
  return { label: "Blunder", cls: "bad" };
}


/** The street a log entry is on. */
export function streetOf(e) {
  return e.src === "preflop" || e.cat !== undefined ? "preflop" : e.street || "flop";
}

/**
 * The situation of a decision, as {id, label}: "Facing an open, BB" or "River, facing a bet".
 * Decisions against a player type get their own rows, since the best play there isn't GTO's.
 * `name(id)` names a player type.
 */
export function leakKey(e, name = (id) => id) {
  if (streetOf(e) === "preflop") return { id: `pre|${e.cat}|${e.seat}`, label: `${PF_CAT[e.cat] || e.cat}, ${SEATS[e.seat] ?? "?"}` };
  const vs = e.vs ? `|${e.vs}` : "";
  const who = e.vs ? ` · vs ${name(e.vs)}` : "";
  return { id: `post|${e.street}|${e.type}${vs}`, label: `${cap(e.street)}, ${POST_TYPES[e.type] || e.type}${who}` };
}

/** Whether an entry has a situation at all (very old ones may not). */
export function hasSituation(e) {
  return streetOf(e) === "preflop" ? e.cat !== undefined : !!e.street && !!e.type;
}

function emptyTotals() {
  return { n: 0, ok: 0, loss: 0, lp: 0, lpn: 0, grades: [0, 0, 0, 0], graded: 0 };
}

function add(t, e) {
  t.n += 1;
  t.ok += e.ok ? 1 : 0;
  t.loss += e.loss || 0;
  if (e.lp !== undefined) {
    t.lp += e.lp;
    t.lpn += 1;
  }
  const g = e.g ?? (e.ok ? 0 : undefined);
  if (g !== undefined && g >= 0 && g < 4) {
    t.grades[g] += 1;
    t.graded += 1;
  }
}

/** Adds daily totals ({n, ok, loss, lp, lpn, grades}) into `t`. */
function addTotals(t, d) {
  t.n += d.n;
  t.ok += d.ok;
  t.loss += d.loss;
  t.lp += d.lp || 0;
  t.lpn += d.lpn || 0;
  (d.grades || []).forEach((x, i) => (t.grades[i] += x));
  t.graded += (d.grades || []).reduce((a, b) => a + b, 0);
}

/** Totals for a list of entries: decisions, correct, bb lost, % of pot lost, grades. */
export function summarize(entries) {
  const t = emptyTotals();
  for (const e of entries) add(t, e);
  return t;
}

/** Derived rates of a totals object. */
export function rates(t) {
  return {
    n: t.n,
    acc: t.n ? t.ok / t.n : null,
    lossEach: t.n ? t.loss / t.n : null,
    lpEach: t.lpn ? t.lp / t.lpn : null,
  };
}

/** Local midnight of a time. */
export function dayStart(t) {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "2026-11-29", the local day of a time. */
export function dayKey(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function keyToTime(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

/**
 * The window for a range ("7d", "30d", "90d" or "all") ending now, and the window just before
 * it of the same length (null for "all").
 */
export function rangeBounds(range, now = Date.now(), earliest = now) {
  const days = { "7d": 7, "30d": 30, "90d": 90 }[range];
  const to = now + 1;
  if (!days) {
    return { from: Math.min(dayStart(earliest), dayStart(now)), to, prev: null };
  }
  const from = dayStart(now) - (days - 1) * DAY;
  return { from, to, prev: { from: from - days * DAY, to: from } };
}

/** Entries in [from, to) that match the source and situation filters. */
export function filterEntries(entries, { from = -Infinity, to = Infinity, src = "all", leak = null, name } = {}) {
  return entries.filter((e) => e.t >= from && e.t < to && (src === "all" || e.src === src)
    && (!leak || (hasSituation(e) && leakKey(e, name).id === leak)));
}

/** "day", "week" or "month": the bucket size that keeps a trend readable over a window. */
export function unitFor(from, to) {
  const days = (to - from) / DAY;
  return days <= 45 ? "day" : days <= 200 ? "week" : "month";
}

function bucketStart(t, unit) {
  const d = new Date(dayStart(t));
  if (unit === "week") {
    const back = (d.getDay() + 6) % 7; // weeks start on Monday
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
  }
  if (unit === "month") return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  return d.getTime();
}

function nextBucket(start, unit) {
  const d = new Date(start);
  if (unit === "week") return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7).getTime();
  if (unit === "month") return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

/**
 * Totals per day, week or month between `from` and `to`, from the raw entries plus the daily
 * totals of decisions that left the log (`daily`, keyed "YYYY-MM-DD|src"), which only count
 * without a situation filter. Buckets without decisions are kept, with n = 0.
 */
export function buckets(entries, daily, { from, to, unit, src = "all", leak = null, name } = {}) {
  const out = [];
  const index = new Map();
  for (let s = bucketStart(from, unit); s < to; s = nextBucket(s, unit)) {
    const b = { start: s, end: nextBucket(s, unit), ...emptyTotals() };
    index.set(s, b);
    out.push(b);
  }
  for (const e of filterEntries(entries, { from, to, src, leak, name })) {
    const b = index.get(bucketStart(e.t, unit));
    if (b) add(b, e);
  }
  if (!leak && daily) {
    for (const [key, d] of Object.entries(daily)) {
      const [day, dsrc] = key.split("|");
      if (src !== "all" && dsrc !== src) continue;
      const t = keyToTime(day);
      if (t < from || t >= to) continue;
      const b = index.get(bucketStart(t, unit));
      if (b) addTotals(b, d);
    }
  }
  return out;
}

/** Totals over a window including archived days (no situation filter). */
export function windowTotals(entries, daily, { from, to, src = "all", leak = null, name } = {}) {
  const t = summarize(filterEntries(entries, { from, to, src, leak, name }));
  if (!leak && daily) {
    for (const [key, d] of Object.entries(daily)) {
      const [day, dsrc] = key.split("|");
      const time = keyToTime(day);
      if ((src === "all" || dsrc === src) && time >= from && time < to) addTotals(t, d);
    }
  }
  return t;
}

/**
 * Whether a set of decisions is getting better: accuracy in the later half against the earlier
 * half, by time. Needs at least 12 decisions.
 */
export function trend(entries) {
  if (entries.length < 12) return { kind: "few", delta: null };
  const sorted = [...entries].sort((a, b) => a.t - b.t);
  const half = Math.floor(sorted.length / 2);
  const acc = (list) => list.reduce((s, e) => s + (e.ok ? 1 : 0), 0) / list.length;
  const early = sorted.slice(0, half);
  const late = sorted.slice(half);
  const delta = acc(late) - acc(early);
  const lossDelta = late.reduce((s, e) => s + e.loss, 0) / late.length - early.reduce((s, e) => s + e.loss, 0) / early.length;
  const kind = delta >= 0.08 ? "better" : delta <= -0.08 ? "worse" : "steady";
  return { kind, delta, lossDelta };
}

/**
 * Situations by EV lost, the costliest first, each with its spots (preflop: "BB vs BTN open";
 * postflop: the spot drilled) and a trend.
 */
export function leakTable(entries, name) {
  const map = new Map();
  for (const e of entries) {
    if (!hasSituation(e)) continue;
    const { id, label } = leakKey(e, name);
    let r = map.get(id);
    if (!r) map.set(id, (r = { id, label, street: streetOf(e), ...emptyTotals(), entries: [], spots: new Map() }));
    add(r, e);
    r.entries.push(e);
    const spot = e.spot || "Other spots";
    let s = r.spots.get(spot);
    if (!s) r.spots.set(spot, (s = { label: spot, ...emptyTotals() }));
    add(s, e);
  }
  return [...map.values()]
    .map((r) => ({ ...r, trend: trend(r.entries), spots: [...r.spots.values()].sort((a, b) => b.loss - a.loss) }))
    .sort((a, b) => b.loss - a.loss || b.n - a.n);
}

/** Totals by street, by seat (preflop seats, and in or out of position after the flop) or by source. */
export function breakdown(entries, by) {
  const map = new Map();
  const keyOf = (e) => {
    if (by === "street") return streetOf(e);
    if (by === "src") return e.src;
    if (streetOf(e) === "preflop") return e.seat === undefined ? null : SEATS[e.seat];
    return e.pos === "oop" ? "Out of position" : e.pos === "ip" ? "In position" : null;
  };
  for (const e of entries) {
    const k = keyOf(e);
    if (k == null) continue;
    let r = map.get(k);
    if (!r) map.set(k, (r = { key: k, ...emptyTotals() }));
    add(r, e);
  }
  const order = by === "street" ? STREET_ORDER : by === "src" ? SOURCES.map(([id]) => id) : [...SEATS, "Out of position", "In position"];
  return [...map.values()].sort((a, b) => {
    const ia = order.indexOf(a.key);
    const ib = order.indexOf(b.key);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}

/** Drill sessions: runs of decisions with less than `gap` between them, the latest first. */
export function sessions(entries, gap = 30 * 60000) {
  const sorted = [...entries].sort((a, b) => a.t - b.t);
  const out = [];
  let cur = null;
  for (const e of sorted) {
    if (!cur || e.t - cur.end > gap) {
      cur = { start: e.t, end: e.t, ...emptyTotals(), srcs: new Set() };
      out.push(cur);
    }
    cur.end = e.t;
    cur.srcs.add(e.src);
    add(cur, e);
  }
  return out.reverse();
}

/**
 * Folds the log entries before `keep` into daily totals per source, for the long-term trend.
 * Returns the entries to keep.
 */
export function archive(log, daily, keep) {
  if (log.length <= keep) return log;
  const drop = log.length - keep;
  for (const e of log.slice(0, drop)) {
    const key = `${dayKey(e.t)}|${e.src}`;
    const d = (daily[key] ??= { n: 0, ok: 0, loss: 0, lp: 0, lpn: 0, grades: [0, 0, 0, 0] });
    d.n += 1;
    d.ok += e.ok ? 1 : 0;
    d.loss = +(d.loss + (e.loss || 0)).toFixed(3);
    if (e.lp !== undefined) {
      d.lp = +(d.lp + e.lp).toFixed(2);
      d.lpn += 1;
    }
    const g = e.g ?? (e.ok ? 0 : undefined);
    if (g !== undefined) d.grades[g] += 1;
  }
  return log.slice(drop);
}

/** The Drill's stored log and daily totals, or empty ones. */
export function loadDrillData(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage?.getItem(STORE) || "null");
    if (saved) return { log: Array.isArray(saved.log) ? saved.log : [], daily: saved.daily || {} };
  } catch {}
  return { log: [], daily: {} };
}

/** The earliest decision on record, for the "all time" window. */
export function earliest(log, daily) {
  let t = Infinity;
  for (const e of log) if (e.t < t) t = e.t;
  for (const key of Object.keys(daily || {})) t = Math.min(t, keyToTime(key.split("|")[0]));
  return Number.isFinite(t) ? t : Date.now();
}
