// Tests for the chart checks against published numbers (web/js/pfpack.js, chartChecks).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CHECKS, chartChecks, lineTo, walk } from "../web/js/pfpack.js";

const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
const IDS = ["100bb", "100bb-rake", "50bb-rake", "200bb-rake"];

test("every bundled chart has every check, each a full split of the range", () => {
  for (const id of IDS) {
    const pack = read(`../web/data/preflop/${id}.json`);
    const checks = chartChecks(pack);
    assert.deepEqual(checks.map((c) => c.id), CHECKS.map((c) => c[0]), id);
    for (const c of checks) {
      assert.ok(Math.abs(c.fold + c.call + c.raise - 1) < 1e-6, `${id} ${c.id}`);
      assert.ok(Math.abs(c.play - c.call - c.raise) < 1e-6, `${id} ${c.id}`);
      const seat = CHECKS.find((x) => x[0] === c.id)[3];
      assert.equal(walk(pack, c.history).node.s, seat, `${id} ${c.id} is the seat's decision`);
    }
    const by = Object.fromEntries(checks.map((c) => [c.id, c]));
    assert.equal(by.btn_open.call, 0, "a raise-or-fold open never limps");
    assert.ok(by.btn_open.play > by.co_open.play, `${id}: the BTN opens wider than the CO`);
    assert.ok(by.bb_vs_sb.play > by.bb_vs_btn.play, `${id}: the BB defends wider against the SB`);
  }
});

test("lines that the chart doesn't have are null", () => {
  const pack = read("../web/data/preflop/100bb.json");
  assert.equal(lineTo(pack, [[4, "call"]], 5), null, "the SB doesn't limp in these charts");
  assert.deepEqual(lineTo(pack, [], 0), [], "UTG acts first");
});

test("the published bands are well formed and name checks and sources that exist", () => {
  const ref = read("../web/data/preflop/reference.json");
  const ids = new Set(CHECKS.map((c) => c[0]));
  for (const [id, r] of Object.entries(ref.checks)) {
    assert.ok(ids.has(id), id);
    assert.ok(ref.sources[r.source]?.url.startsWith("https://"), `${id} source`);
    for (const k of ["play", "call", "raise"]) {
      if (!r[k]) continue;
      const [lo, hi] = r[k];
      assert.ok(lo >= 0 && lo <= hi && hi <= 1, `${id} ${k}`);
    }
  }
});
