// Tests for measuring the rake from your hands (web/js/rake.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as K from "../web/js/rake.js";

let id = 0;
/** A hand at $0.05/$0.10 where the hero put `mine` bb into a `pot` bb pot. Rake 5% down to the cent, capped at $0.30. */
function hand({ pot, flop = true, mine = pot / 2, site = "PokerStars", rate = 0.05, cap = 3, nfnd = true }) {
  const cents = Math.floor(pot * 0.1 * rate * 100 + 1e-9); // the pot in $ is pot * 0.1
  let rake = flop || !nfnd ? Math.min(cents / 10, cap) : 0;
  return { key: `x|${++id}`, site, cur: "$", sb: 0.05, bb: 0.1, pot, rake, board: flop ? ["Ks", "7d", "2c"] : [], hero: "Hero", invested: { Hero: mine } };
}

test("rate, cap and no flop no drop are read from the hands", () => {
  const hands = [];
  for (let p = 6; p <= 120; p += 3) hands.push(hand({ pot: p }));
  for (let i = 0; i < 10; i++) hands.push(hand({ pot: 2.5, flop: false, mine: 1 }));
  const [s] = K.measureRake(hands);
  assert.equal(s.stakes, "$0.05/$0.10");
  assert.equal(s.n, hands.length);
  assert.equal(s.rate, 0.05);
  assert.equal(s.cap_bb, 3);
  assert.ok(s.capHands >= 2);
  assert.equal(s.nfnd, true);
  assert.deepEqual(s.rake, { rate: 0.05, cap_bb: 3 });
  // Half of every raked pot is the hero's, so the hero paid half the rake.
  const total = hands.reduce((t, h) => t + h.rake, 0);
  assert.ok(Math.abs(s.paid_bb - total / 2) < 1e-9);
  assert.ok(Math.abs(s.per100 - (total / 2 / hands.length) * 100) < 1e-9);
});

test("no cap is reported when no pot reached one, and an unraked stake has no rake", () => {
  const small = [10, 14, 18, 22, 30, 40, 50].map((pot) => hand({ pot, site: "GGPoker", rate: 0.045, cap: 100 }));
  const free = [10, 20].map((pot) => ({ ...hand({ pot }), site: "Home", rake: 0 }));
  const [gg, home] = K.measureRake([...small, ...free]);
  assert.equal(gg.site, "GGPoker");
  assert.equal(gg.cap_bb, 0);
  assert.ok(Math.abs(gg.rate - 0.045) < 0.0015, `rate ${gg.rate}`);
  assert.equal(gg.rough, true, "fewer than 20 raked hands");
  assert.deepEqual(home.rake, { rate: 0, cap_bb: 0 });
  assert.equal(home.paid_bb, 0);
  assert.equal(gg.nfnd, null, "no hand ended before the flop");
  assert.equal(home.unraked, false, "two unraked flops could be small pots rounded down");
  const many = Array.from({ length: 20 }, (_, i) => ({ ...hand({ pot: 10 + i }), site: "Home", rake: 0 }));
  assert.equal(K.measureRake(many)[0].unraked, true);
});

test("presets: no rake, the charts' rake and every raked stake you played", () => {
  const stakes = K.measureRake([...[20, 40, 60, 80, 100, 120, 140].map((pot) => hand({ pot }))]);
  const presets = K.rakePresets(stakes);
  assert.deepEqual(presets.map((p) => p.id), ["none", "charts", `hands:${stakes[0].key}`]);
  assert.match(presets[2].name, /^PokerStars \$0\.05\/\$0\.10: 5% capped at 3bb \(few hands\)$/);
  assert.equal(K.presetFor(presets, { rate: 0.05, cap_bb: 3 }), "charts");
  assert.equal(K.presetFor(presets, { rate: 0.04, cap_bb: 1 }), "custom");
  assert.equal(K.rakeText({ rate: 0.045, cap_bb: 0 }), "4.5%, no cap");
  assert.equal(K.rakeText({ rate: 0 }), "no rake");
});
