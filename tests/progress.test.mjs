// Tests for the Progress tab's numbers (web/js/progress.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as P from "../web/js/progress.js";

const day = (d, h = 12) => new Date(2026, 10, d, h).getTime(); // November 2026, local time

function entry(d, extra = {}) {
  return { t: day(d), src: "preflop", cat: "vsopen", seat: 5, loss: 0, lp: 0, ok: 1, g: 0, spot: "BB vs BTN open", ...extra };
}

test("situations are named like the Drill's leak report", () => {
  assert.deepEqual(P.leakKey({ src: "preflop", cat: "vs3b", seat: 3 }), { id: "pre|vs3b|3", label: "Facing a 3-bet, BTN" });
  assert.deepEqual(P.leakKey({ src: "flops", street: "flop", type: "bet" }), { id: "post|flop|bet", label: "Flop, facing a bet" });
  const typed = P.leakKey({ src: "live", street: "river", type: "checked", vs: "station" }, () => "Calling station");
  assert.deepEqual(typed, { id: "post|river|checked|station", label: "River, checked to you · vs Calling station" });
  assert.equal(P.streetOf({ src: "live", street: "turn" }), "turn");
});

test("totals and rates", () => {
  const t = P.summarize([entry(1), entry(1, { ok: 0, loss: 1.5, lp: 20, g: 3 }), entry(2, { ok: 0, loss: 0.5, g: 1, lp: undefined })]);
  assert.equal(t.n, 3);
  assert.equal(t.ok, 1);
  assert.equal(t.loss, 2);
  assert.deepEqual(t.grades, [1, 1, 0, 1]);
  const r = P.rates(t);
  assert.ok(Math.abs(r.acc - 1 / 3) < 1e-9);
  assert.ok(Math.abs(r.lossEach - 2 / 3) < 1e-9);
  assert.equal(r.lpEach, 10); // only entries with a saved % of the pot count
  // An old entry without a grade counts as correct when it was right, and isn't graded otherwise.
  const old = P.summarize([{ t: 1, src: "preflop", cat: "open", seat: 0, loss: 0, ok: 1 }, { t: 2, src: "preflop", cat: "open", seat: 0, loss: 1, ok: 0 }]);
  assert.deepEqual(old.grades, [1, 0, 0, 0]);
  assert.equal(old.graded, 1);
});

test("windows end today and have a window of the same length before them", () => {
  const now = day(29, 15);
  const w = P.rangeBounds("7d", now);
  assert.equal(w.from, new Date(2026, 10, 23).getTime());
  assert.ok(w.to > now);
  assert.equal(w.prev.to, w.from);
  assert.equal(w.prev.from, new Date(2026, 10, 16).getTime());
  const all = P.rangeBounds("all", now, day(3));
  assert.equal(all.from, new Date(2026, 10, 3).getTime());
  assert.equal(all.prev, null);
  assert.equal(P.unitFor(w.from, w.to), "day");
  assert.equal(P.unitFor(day(1), day(1) + 100 * 86400000), "week");
  assert.equal(P.unitFor(day(1), day(1) + 400 * 86400000), "month");
});

test("buckets count each day, keep empty days and add archived totals", () => {
  const log = [entry(27), entry(27, { ok: 0, loss: 1 }), entry(29, { src: "flops", cat: undefined, seat: undefined, street: "flop", type: "bet" })];
  const daily = { "2026-11-28|preflop": { n: 4, ok: 3, loss: 0.5, lp: 4, lpn: 4, grades: [3, 1, 0, 0] } };
  const from = new Date(2026, 10, 27).getTime();
  const to = day(29, 23);
  const list = P.buckets(log, daily, { from, to, unit: "day" });
  assert.deepEqual(list.map((b) => b.n), [2, 4, 1]);
  assert.deepEqual(list.map((b) => b.ok), [1, 3, 1]);
  // A source filter applies to the archive too; a situation filter leaves it out.
  assert.deepEqual(P.buckets(log, daily, { from, to, unit: "day", src: "flops" }).map((b) => b.n), [0, 0, 1]);
  assert.deepEqual(P.buckets(log, daily, { from, to, unit: "day", leak: "pre|vsopen|5" }).map((b) => b.n), [2, 0, 0]);
  const total = P.windowTotals(log, daily, { from, to });
  assert.equal(total.n, 7);
  // Weeks start on Monday: Nov 23 2026 is a Monday.
  const weeks = P.buckets(log, daily, { from: day(20), to, unit: "week" });
  assert.equal(new Date(weeks[0].start).getDate(), 16);
  assert.equal(weeks.at(-1).n, 7);
});

test("the leak table puts the costliest situation first, with its spots", () => {
  const log = [
    entry(1, { ok: 0, loss: 2 }),
    entry(1, { ok: 0, loss: 1, spot: "BB vs CO open" }),
    entry(1, { cat: "open", seat: 3, spot: "BTN first in", ok: 0, loss: 0.5 }),
    entry(2, { src: "flops", cat: undefined, seat: undefined, street: "flop", type: "checked", loss: 0.1, ok: 1, spot: "BTN vs BB" }),
    { t: day(2), src: "flops", loss: 9, ok: 0 }, // too old to have a situation
  ];
  const rows = P.leakTable(log);
  assert.deepEqual(rows.map((r) => r.id), ["pre|vsopen|5", "pre|open|3", "post|flop|checked"]);
  assert.equal(rows[0].loss, 3);
  assert.deepEqual(rows[0].spots.map((s) => s.label), ["BB vs BTN open", "BB vs CO open"]);
  assert.equal(rows[0].trend.kind, "few");
});

test("trend compares later decisions with earlier ones", () => {
  const early = Array.from({ length: 10 }, (_, i) => entry(1 + i, { ok: i < 4 ? 1 : 0, loss: 1 }));
  const late = Array.from({ length: 10 }, (_, i) => entry(15 + i, { ok: i < 8 ? 1 : 0, loss: 0.2 }));
  const t = P.trend([...late, ...early]);
  assert.equal(t.kind, "better");
  assert.ok(Math.abs(t.delta - 0.4) < 1e-9);
  assert.ok(t.lossDelta < 0);
  assert.equal(P.trend([...early, ...early.map((e) => ({ ...e, t: e.t + 30 * 86400000 }))]).kind, "steady");
});

test("breakdowns by street and seat, in table order", () => {
  const log = [
    entry(1, { src: "live", cat: undefined, seat: undefined, street: "river", type: "bet", pos: "ip" }),
    entry(1),
    entry(1, { src: "flops", cat: undefined, seat: undefined, street: "flop", type: "first", pos: "oop" }),
  ];
  assert.deepEqual(P.breakdown(log, "street").map((r) => r.key), ["preflop", "flop", "river"]);
  assert.deepEqual(P.breakdown(log, "seat").map((r) => r.key), ["BB", "Out of position", "In position"]);
  assert.deepEqual(P.breakdown(log, "src").map((r) => r.key), ["preflop", "flops", "live"]);
});

test("sessions split on a 30-minute gap, the latest first", () => {
  const t0 = day(5, 10);
  const log = [0, 5, 20, 70, 80].map((m) => ({ ...entry(5), t: t0 + m * 60000 }));
  const s = P.sessions(log);
  assert.equal(s.length, 2);
  assert.equal(s[0].n, 2);
  assert.equal(s[1].n, 3);
  assert.equal(s[1].end - s[1].start, 20 * 60000);
});

test("old decisions are folded into daily totals per source", () => {
  const log = [entry(1, { ok: 0, loss: 1, lp: 10, g: 2 }), entry(1), entry(2, { src: "flops" }), entry(3)];
  const daily = {};
  const kept = P.archive(log, daily, 1);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].t, day(3));
  assert.deepEqual(daily["2026-11-01|preflop"], { n: 2, ok: 1, loss: 1, lp: 10, lpn: 2, grades: [1, 0, 1, 0] });
  assert.equal(daily["2026-11-02|flops"].n, 1);
  assert.equal(P.archive(kept, daily, 5), kept);
  assert.equal(P.earliest(kept, daily), new Date(2026, 10, 1).getTime());
});

test("the Drill's store is read from storage, and a broken one reads as empty", () => {
  const store = (v) => ({ getItem: () => v });
  assert.deepEqual(P.loadDrillData(store(null)), { log: [], daily: {} });
  assert.deepEqual(P.loadDrillData(store("{nope")), { log: [], daily: {} });
  const got = P.loadDrillData(store(JSON.stringify({ log: [entry(1)], daily: { a: 1 }, totals: {} })));
  assert.equal(got.log.length, 1);
  assert.deepEqual(got.daily, { a: 1 });
});
