// Tests for the range builder (web/js/rangebuilder.js): the spots of a chart, painting mixes,
// typed ranges, and the comparison with the solver's range.
//
// Run from the repo root with: node --test "tests/*.test.mjs"

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const WEB = new URL("../web/", import.meta.url);
const RB = await import(new URL("js/rangebuilder.js", WEB));
const pf = await import(new URL("js/pfpack.js", WEB));
const pack = JSON.parse(await readFile(new URL("data/preflop/100bb.json", WEB), "utf8"));

const spot = (name) => {
  const s = RB.situations(pack).find((x) => x.name === name);
  assert.ok(s, name);
  const at = pf.walk(pack, s.history);
  return { s, at, node: at.node, reach: at.reach[s.seat] };
};

test("a chart has every open, every seat facing every open and every opener facing every 3-bet", () => {
  const list = RB.situations(pack);
  const count = (g) => list.filter((s) => s.group === g).length;
  assert.equal(count("open"), 5);
  assert.equal(count("vsopen"), 15);
  assert.equal(count("vs3b"), 15);
  assert.equal(new Set(list.map((s) => s.id)).size, list.length);
  for (const s of list) {
    const at = pf.walk(pack, s.history);
    assert.equal(at.node.s, s.seat, s.name);
    assert.ok(!at.node.t && !at.node.cut, s.name);
    assert.equal(at.level, s.group === "open" ? 0 : s.group === "vsopen" ? 1 : 2, s.name);
  }
  assert.ok(list.some((s) => s.name === "BB vs BTN open"));
  assert.ok(list.some((s) => s.name === "BTN open, BB 3-bet, BTN to act"));
});

test("painting a mix keeps it a mix", () => {
  const actions = [["fold", 0], ["call", 2.5], ["raise", 10]];
  assert.deepEqual(RB.defaultMix(actions), [1, 0, 0]);
  assert.deepEqual(RB.defaultMix([["check", 1], ["raise", 4]]), [1, 0]);
  let m = RB.paintMix(null, actions, 2, 1);
  assert.deepEqual(m, [0, 0, 1]);
  m = RB.paintMix(m, actions, 1, 0.5);
  assert.deepEqual(m, [0, 0.5, 0.5], "a half call makes room in the raise");
  m = RB.paintMix(m, actions, 2, 0.25);
  assert.deepEqual(m, [0.25, 0.5, 0.25]);
  assert.deepEqual(RB.paintMix(m, actions, 0, 1), [1, 0, 0], "painting fold clears the hand");
  for (const x of [m, RB.paintMix(m, actions, 1, 0.9)]) assert.ok(Math.abs(x.reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test("typed ranges paint the hands they name", () => {
  const { node } = spot("BB vs BTN open");
  const painted = RB.paintText(new Array(169).fill(null), node.a, 2, "QQ+, AKs, A5s:0.5");
  const mix = (cls) => RB.mixOf(painted, node.a, pf.CLASS_INDEX.get(cls));
  assert.equal(mix("AA")[2], 1);
  assert.equal(mix("QQ")[2], 1);
  assert.equal(mix("JJ")[2], 0);
  assert.equal(mix("AKs")[2], 1);
  assert.equal(mix("A5s")[2], 0.5);
  assert.equal(mix("A5s")[0], 0.5);
});

test("the solver's own range gives up nothing, and folding everything gives up a lot", () => {
  for (const name of ["BTN first in", "BB vs BTN open", "BTN open, BB 3-bet, BTN to act"]) {
    const { node, reach } = spot(name);
    const own = RB.compareRange(node, reach, RB.solverPainted(node, reach));
    assert.ok(own.lossEach < 0.002, `${name}: ${own.lossEach}`);
    assert.ok(own.agree > 0.995, `${name}: ${own.agree}`);
    assert.ok(Math.abs(own.play.yours - own.play.solver) < 0.002);
    assert.equal(RB.rangeGrade(own).label, "Spot on");
    const none = RB.compareRange(node, reach, new Array(169).fill(null));
    assert.equal(none.play.yours, 0);
    assert.ok(none.lossEach > own.lossEach + 0.02, `${name}: folding all loses ${none.lossEach}`);
    assert.ok(none.mistakes.length > 5);
    for (let i = 1; i < none.mistakes.length; i++) {
      const a = none.mistakes[i - 1];
      const b = none.mistakes[i];
      assert.ok(a.w * a.loss >= b.w * b.loss - 1e-12, "costliest first");
    }
  }
});

test("hands that never get there are left out", () => {
  const { node, reach } = spot("BTN open, BB 3-bet, BTN to act");
  const cmp = RB.compareRange(node, reach, new Array(169).fill(null));
  const c72 = pf.CLASS_INDEX.get("72o");
  assert.ok(!RB.inRange(reach, c72), "the button doesn't open 72o");
  assert.ok(!cmp.classes.some((x) => x.cls === "72o"));
  assert.ok(Math.abs(cmp.combos - pf.rangeCombos(Float32Array.from(reach, (r) => (r >= RB.MIN_REACH ? r : 0)))) < 1e-6);
});

test("a mistake reads in words", () => {
  const { node, reach, at } = spot("BB vs BTN open");
  const cmp = RB.compareRange(node, reach, new Array(169).fill(null));
  const t = RB.mistakeText(cmp.mistakes[0], node.a, at.level);
  assert.equal(t.yours, "Fold");
  assert.ok(t.solver.length > 2);
  assert.ok(t.loss > 0);
});

test("saved ranges survive bad data", () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.deepEqual(RB.loadRanges(storage), {});
  mem.set(RB.STORE, "nope");
  assert.deepEqual(RB.loadRanges(storage), {});
  RB.saveRanges({ [RB.rangeKey("100bb", [0, 1])]: { painted: [] } }, storage);
  assert.ok(RB.loadRanges(storage)["100bb|0,1"]);
});
