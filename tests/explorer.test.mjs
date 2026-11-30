// Tests for the range explorer (web/js/explorer.js): exact range-vs-range equity with card
// removal, distributions, the cards to come, flop textures and pots from the preflop charts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRange } from "../web/js/cards.js";
import { equityVsRange } from "../web/js/handeval.js";
import * as X from "../web/js/explorer.js";
import { chartPot, POTS } from "../web/js/explorerview.js";
import { textureOf } from "../web/js/simplify.js";
import { SEATS } from "../web/js/pfpack.js";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test("each combo's equity matches the one-hand calculator, and the two ranges' equities add to 1", () => {
  const A = parseRange("AA,KK,AKs,AQo,76s,55,A5s:0.5");
  const B = parseRange("QQ+,AKo,KQs,JTs,98s:0.25,22");
  for (const board of ["Ks7d2c", "Ks7d2c9h", "Ks7d2c9h3s"]) {
    const r = X.explore(A, B, board);
    assert.ok(close(r.a.equity + r.b.equity, 1, 1e-9), `${board}: ${r.a.equity} + ${r.b.equity}`);
    const other = X.rangeCombos(B, board).map((x) => [x.combo, x.w]);
    for (const h of r.a.hands.filter((_, i) => i % 7 === 0)) {
      assert.ok(close(h.eq, equityVsRange(h.combo, board, other).eq, 1e-9), `${h.combo} on ${board}`);
    }
    const shares = Object.values(r.a.buckets).reduce((t, x) => t + x, 0);
    assert.ok(close(shares, 1, 1e-9));
    const cats = Object.values(r.b.cats).reduce((t, x) => t + x.share, 0);
    assert.ok(close(cats, 1, 1e-9));
  }
});

test("AA against KK: a known equity, and the king turns that flip it", () => {
  const r = X.explore(parseRange("AA"), parseRange("KK"), "7c5d2h");
  // About 91% for aces against kings on a low rainbow flop.
  assert.ok(r.a.equity > 0.89 && r.a.equity < 0.93, `${r.a.equity}`);
  assert.ok(close(r.a.buckets.nuts, 1));
  assert.equal(r.next.length, 49);
  const king = r.next.find((c) => c.card === "Ks");
  const ace = r.next.find((c) => c.card === "As");
  assert.ok(king.change < -0.5);
  assert.ok(close(ace.eq, 1));
  // The distribution runs from the best hands to the worst.
  const d = X.distribution(r.b.hands);
  assert.ok(d.every((p, i) => i === 0 || p[1] <= d[i - 1][1] + 1e-12));
});

test("card removal: a combo the other range holds is never counted against itself", () => {
  // Only AsAh against only AsAh and AdAc: the first range can face only AdAc.
  const r = X.explore(new Map([["AA", 1]]), new Map([["AA", 1]]), "Kc7d2h");
  assert.ok(close(r.a.equity, 0.5, 0.02));
  const B = X.rangeCombos(new Map([["AA", 1]]), "Kc7d2h");
  const A = X.rangeCombos(new Map([["AA", 1]]), "Kc7d2h");
  const res = X.rangeVsRange(A, B, [cardId("Kc"), cardId("7d"), cardId("2h")], X.runoutsOf([cardId("Kc"), cardId("7d"), cardId("2h")]).slice(0, 1));
  // Each aces combo faces exactly one other (the one with no shared card) on a runout without aces.
  for (let i = 0; i < A.length; i++) assert.equal(res.a.den[i], 1);
});

function cardId(c) {
  return 4 * "23456789TJQKA".indexOf(c[0]) + { c: 0, d: 1, h: 2, s: 3 }[c[1]];
}

test("bad boards and empty ranges are reported, not crashed on", () => {
  assert.throws(() => X.explore(parseRange("AA"), parseRange("KK"), "Ks7d"), /3 to 5/);
  assert.throws(() => X.explore(parseRange("AA"), parseRange("KK"), "KsKs2c"), /3 to 5/);
  assert.throws(() => X.explore(parseRange("AA"), parseRange("KK"), "AsAhAd"), /first range has no hands/);
});

test("pots from a preflop chart: who's in, the ranges, the pot and the stacks", () => {
  const pack = JSON.parse(read("../web/data/preflop/100bb-rake.json"));
  const btn = chartPot(pack, POTS.find((p) => p[0] === "BTN open, BB call")[1]);
  assert.deepEqual(btn.players.map((s) => SEATS[s]), ["BB", "BTN"]);
  assert.equal(btn.pot, 5.5);
  assert.equal(btn.stack, 97.5);
  assert.ok(btn.combos[0] > 200 && btn.combos[1] > 200);
  const co = chartPot(pack, POTS.find((p) => p[0] === "CO open, BTN call")[1]);
  if (co) assert.deepEqual(co.players.map((s) => SEATS[s]), ["CO", "BTN"]);
  const threebet = chartPot(pack, POTS.find((p) => p[0] === "BTN open, BB 3-bet, BTN call")[1]);
  assert.deepEqual(threebet.players.map((s) => SEATS[s]), ["BB", "BTN"]);
  assert.ok(threebet.pot > 15);
  // Every listed pot either exists in the chart heads-up or is left out cleanly.
  for (const [, steps] of POTS) {
    const p = chartPot(pack, steps);
    if (p) assert.equal(p.players.length, 2);
  }
});

test("flop textures: every sampled flop lands in one group, the same each time", async () => {
  const A = parseRange("22+,A2s+,K9s+,QTs+,JTs,ATo+,KJo+");
  const B = parseRange("TT+,AQs+,AKo");
  const rows = await X.textureSurvey(A, B, textureOf, { flops: 24, runouts: 10 });
  assert.equal(rows.reduce((t, r) => t + r.flops, 0), 24);
  assert.ok(close(rows.reduce((t, r) => t + r.share, 0), 1));
  for (const r of rows) assert.ok(r.eq > 0 && r.eq < 1 && r.b.top >= r.b.nuts);
  const again = await X.textureSurvey(A, B, textureOf, { flops: 24, runouts: 10 });
  assert.deepEqual(again, rows);
});
