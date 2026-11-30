// Tests for the aggregate flop reports (web/js/aggregate.js): grouping every flop by texture,
// weighting each by how often it comes up, and the c-bet of every spot.
//
// Run from the repo root with: node --test "tests/*.test.mjs"

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const WEB = new URL("../web/", import.meta.url);
const AG = await import(new URL("js/aggregate.js", WEB));
const { flopShares } = await import(new URL("js/flops.js", WEB));

const json = async (path) => JSON.parse(await readFile(new URL(path, WEB), "utf8"));
const index = await json("data/library/index.json");
const ALL = index.flops;

test("every flop falls in one of each grouping's groups", () => {
  assert.equal(ALL.length, 1755);
  assert.equal(ALL.reduce((s, [, n]) => s + n, 0), 22100);
  for (const g of AG.GROUPINGS) {
    const counts = new Map();
    for (const [flop, n] of ALL) {
      const name = g.of(flop);
      assert.ok(g.order.includes(name), `${g.id}: ${flop} -> ${name}`);
      counts.set(name, (counts.get(name) || 0) + n);
    }
    assert.equal([...counts.values()].reduce((a, b) => a + b, 0), 22100);
  }
  const suits = AG.groupingById("suits");
  assert.equal(suits.of("AsKs2s"), "Monotone");
  assert.equal(suits.of("AsKs2d"), "Two-tone");
  assert.equal(AG.groupingById("high").of("Td9c2h"), "T-high");
  assert.equal(AG.groupingById("high").of("8d7c2h"), "9- to 7-high");
  assert.equal(AG.groupingById("pairs").of("8d8c8h"), "Trips");
  assert.equal(AG.groupingById("straights").of("Kd7c2h"), "No straight possible");
  assert.equal(AG.groupingById("straights").of("9d8c7h"), "Three or more straights");
  assert.equal(AG.groupingById("wet").of("Kd7c2h"), "Dry (rainbow, disconnected)");
  assert.equal(AG.groupingById("wet").of("Jd9d8c"), "Wet (two-tone and connected)");
  assert.equal(AG.shortGroup(AG.groupingById("wet"), "Dry (rainbow, disconnected)"), "Dry");
  assert.equal(AG.shortGroup(AG.groupingById("suits"), "Rainbow"), "Rainbow");
});

test("each flop is played as its closest solved flop, with the weights the Reports tab uses", () => {
  const spot = index.spots.find((s) => s.id === "btn_vs_bb_srp");
  const solved = spot.flops.map((f) => f.flop);
  const assigned = AG.assignFlops(ALL, solved);
  assert.equal(assigned.length, 1755);
  for (const f of solved) assert.equal(assigned.find((a) => a.flop === f).solved, f, "a solved flop stands for itself");
  const shares = flopShares(solved, ALL);
  const byAssign = new Map();
  for (const a of assigned) byAssign.set(a.solved, (byAssign.get(a.solved) || 0) + a.count / 22100);
  for (const [f, share] of shares) assert.ok(Math.abs((byAssign.get(f) || 0) - share) < 1e-9, f);
});

test("the groups add up to the average over all flops", async () => {
  const spot = index.spots.find((s) => s.id === "btn_vs_bb_srp");
  const reports = (await json("data/library/btn_vs_bb_srp/reports.json")).flops;
  const assigned = AG.assignFlops(ALL, spot.flops.map((f) => f.flop).filter((f) => reports[f]));
  for (const g of AG.GROUPINGS) {
    const res = AG.aggregate(assigned, reports, "Check", g);
    assert.ok(res, g.id);
    assert.equal(res.player, "ip");
    assert.ok(Math.abs(res.groups.reduce((s, x) => s + x.share, 0) - 1) < 1e-9, "shares sum to 1");
    assert.equal(res.groups.reduce((s, x) => s + x.flops, 0), 1755);
    res.actions.forEach((_, i) => {
      const mix = res.groups.reduce((s, x) => s + x.share * x.freq[i], 0);
      assert.ok(Math.abs(mix - res.all.freq[i]) < 1e-9, `${g.id} action ${i}`);
    });
    for (const x of [...res.groups, res.all]) {
      assert.ok(Math.abs(x.freq.reduce((a, b) => a + b, 0) - 1) < 0.01);
      assert.ok(x.bets >= 0 && x.bets <= 1);
      if (x.size != null) assert.ok(x.size >= 33 - 1e-9 && x.size <= 75 + 1e-9, `size ${x.size}`);
    }
    assert.deepEqual(res.groups.map((x) => x.group), g.order.filter((name) => res.groups.some((x) => x.group === name)), "in the grouping's order");
  }
});

test("bets and their average size", () => {
  const actions = [{ type: "check" }, { type: "bet", pct: 33 }, { type: "bet", pct: 75 }, { type: "allin" }];
  const b = AG.betting(actions, [0.4, 0.3, 0.2, 0.1]);
  assert.ok(Math.abs(b.total - 0.6) < 1e-12);
  assert.ok(Math.abs(b.size - (0.3 * 33 + 0.2 * 75) / 0.5) < 1e-9);
  assert.equal(AG.betting([{ type: "fold" }, { type: "call" }], [0.5, 0.5]).size, null);
});

test("the c-bet is the raiser's first flop decision", async () => {
  assert.equal(AG.cbetKey({ oop: "SB", ip: "BB", aggressor: "SB" }), "");
  assert.equal(AG.cbetKey({ oop: "BB", ip: "BTN", aggressor: "BTN" }), "Check");
  assert.equal(AG.cbetKey({ oop: "BB", ip: "BTN" }), null);
  const spots = index.spots.filter((s) => ["btn_vs_bb_srp", "sb_vs_bb_srp"].includes(s.id));
  const reports = new Map();
  for (const s of spots) reports.set(s.id, (await json(`data/library/${s.id}/reports.json`)).flops);
  const rows = AG.cbetTable(spots, reports, ALL, AG.groupingById("suits"));
  assert.equal(rows.length, 2);
  for (const { spot, result } of rows) {
    assert.equal(result.player === "oop" ? spot.oop : spot.ip, spot.aggressor, `${spot.id}: the raiser acts`);
    assert.ok(result.all.bets > 0.2 && result.all.bets < 0.95, `${spot.id} c-bets ${result.all.bets}`);
  }
});
