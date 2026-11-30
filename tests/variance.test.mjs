// Tests for the variance and bankroll math (web/js/variance.js): the closed forms, the
// simulation against them, and moving up a stake.
//
// Run from the repo root with: node --test "tests/*.test.mjs"

import { test } from "node:test";
import assert from "node:assert/strict";
import * as V from "../web/js/variance.js";

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);

test("the normal CDF", () => {
  near(V.phi(0), 0.5, 1e-7, "phi(0)");
  near(V.phi(1.96), 0.975, 1e-4, "phi(1.96)");
  near(V.phi(-1), 0.158655, 1e-5, "phi(-1)");
});

test("risk of ruin and the bankroll for a risk are each other's inverse", () => {
  // 5bb/100, standard deviation 90, 30 buy-ins: exp(-2 * 5 * 3000 / 8100).
  near(V.riskOfRuin(5, 90, 3000), Math.exp(-30000 / 8100), 1e-12, "risk at 30 buy-ins");
  for (const risk of [0.1, 0.05, 0.01]) near(V.riskOfRuin(5, 90, V.rollFor(5, 90, risk)), risk, 1e-9, `risk ${risk}`);
  assert.equal(V.riskOfRuin(0, 90, 1e6), 1, "breaking even goes broke eventually");
  assert.equal(V.riskOfRuin(-3, 90, 1e6), 1);
  assert.equal(V.rollFor(-1, 90, 0.05), Infinity);
  // Twice the win rate needs half the bankroll; twice the spread, four times.
  near(V.rollFor(10, 90, 0.05), V.rollFor(5, 90, 0.05) / 2, 1e-9, "double win rate");
  near(V.rollFor(5, 180, 0.05), V.rollFor(5, 90, 0.05) * 4, 1e-9, "double spread");
});

test("how sure a measured win rate is", () => {
  near(V.standardError(90, 10000), 9, 1e-12, "standard error over 10k hands");
  const [lo, hi] = V.interval(5, 90, 10000);
  near(lo, 5 - 1.96 * 9, 1e-9, "low end");
  near(hi, 5 + 1.96 * 9, 1e-9, "high end");
  near(V.handsToProve(5, 90), 100 * (1.96 * 18) ** 2, 1e-6, "hands to prove 5bb/100");
  assert.equal(V.handsToProve(0, 90), Infinity);
  near(V.chanceDown(0, 90, 50000), 0.5, 1e-7, "break-even is down half the time");
  assert.ok(V.chanceDown(5, 90, 100000) < V.chanceDown(5, 90, 10000), "more hands, less chance of being down");
});

test("doubt about the win rate raises the risk of ruin, at least to the chance of not winning", () => {
  const roll = 3000;
  const exact = V.riskOfRuin(5, 90, roll);
  const se = V.standardError(90, 20000);
  const doubt = V.riskWithDoubt(5, 90, roll, se);
  assert.ok(doubt > exact, `${doubt} > ${exact}`);
  assert.ok(doubt >= V.phi(-5 / se) - 1e-6, "at least the chance the true win rate is zero or less");
  near(V.riskWithDoubt(5, 90, roll, 0), exact, 1e-12, "no doubt is the plain risk");
  // A huge sample makes the doubt vanish.
  near(V.riskWithDoubt(5, 90, roll, V.standardError(90, 1e9)), exact, 1e-4, "a billion hands");
});

test("the simulation agrees with the closed forms", () => {
  const hands = 100000;
  const r = V.simulate({ wr: 5, sd: 90, hands, runs: 4000, rng: V.seeded(7) });
  assert.equal(r.x[0], 0);
  assert.equal(r.x.at(-1), hands);
  near(r.final.mean / 100, 50, 3, "mean result in buy-ins (expected 50)");
  near(r.down, V.chanceDown(5, 90, hands), 0.015, "share of runs down");
  // The middle of the runs follows the expected line, and the bands are in order.
  near(r.bands.p50.at(-1), r.expected.at(-1), 300, "median result");
  for (let i = 0; i < r.x.length; i++) {
    assert.ok(r.bands.p5[i] <= r.bands.p25[i] && r.bands.p25[i] <= r.bands.p50[i] && r.bands.p50[i] <= r.bands.p75[i] && r.bands.p75[i] <= r.bands.p95[i]);
  }
  // 90% of results land within 1.645 standard deviations: 1.645 * 90 * sqrt(1000) bb.
  near((r.final.p95 - r.final.p5) / 2, 1.645 * 90 * Math.sqrt(hands / 100), 300, "spread of results");
  assert.equal(r.samples.length, V.SAMPLE_PATHS);
  assert.equal(r.samples[0].length, r.x.length);
  assert.ok(r.drawdown.p95 > r.drawdown.p50 && r.drawdown.p50 > 0);
  assert.ok(r.stretch.p95 >= r.stretch.p50);
});

test("going broke in the simulation stays under the risk of ruin forever", () => {
  const roll = 2000;
  const forever = V.riskOfRuin(3, 90, roll);
  const r = V.simulate({ wr: 3, sd: 90, hands: 1000000, roll, runs: 2000, rng: V.seeded(11) });
  assert.ok(r.broke <= forever + 0.02, `${r.broke} broke in a million hands, ${forever} ever`);
  assert.ok(r.broke >= forever * 0.6, `most ruin comes early: ${r.broke} vs ${forever}`);
  assert.ok(r.brokeBy[0.1] <= r.brokeBy[0.5] && r.brokeBy[0.5] <= r.broke);
  for (const col of [r.bands.p5, r.final.p5].flat()) assert.ok(col >= -roll - 1e-9, "nobody loses more than the bankroll");
  // Doubt about the win rate makes going broke more likely.
  const doubt = V.simulate({ wr: 3, sd: 90, hands: 1000000, roll, runs: 2000, se: V.standardError(90, 20000), rng: V.seeded(11) });
  assert.ok(doubt.broke > r.broke);
});

test("moving up: the bankroll the next stake needs and how long it takes to win it", () => {
  assert.deepEqual(V.nextStake(2), [1, 3]);
  assert.deepEqual(V.nextStake(3), [2, 5]);
  assert.deepEqual(V.nextStake(1), [1, 2]);
  assert.equal(V.nextStake(100), null);
  const m = V.moveUp({ wr: 5, wrNext: 4, sd: 90, bankroll: 6000, bb: 2, nextBb: 5 });
  assert.equal(m.buyinsNext, 12);
  near(m.riskNow, V.riskOfRuin(4, 90, 1200), 1e-12, "risk with today's bankroll");
  const [five, one] = m.needs;
  near(five.money, V.rollFor(4, 90, 0.05) * 5, 1e-9, "bankroll for 5%");
  assert.ok(one.money > five.money);
  assert.ok(!five.ready);
  // The shortfall is won at 5bb/100 of $2: 10 cents a hand.
  near(five.hands, (five.money - 6000) / 0.1, 1e-6, "hands to get there");
  const rich = V.moveUp({ wr: 5, wrNext: 4, sd: 90, bankroll: 1e6, bb: 2, nextBb: 5 });
  assert.ok(rich.needs.every((n) => n.ready && n.hands === 0));
  const loser = V.moveUp({ wr: -1, wrNext: 4, sd: 90, bankroll: 100, bb: 2, nextBb: 5 });
  assert.equal(loser.needs[0].hands, Infinity);
});

test("your numbers from the Bankroll tab", () => {
  const mine = V.fromResults({ rates: { per100: 4.2, adjPer100: 3.1, stdev100: 88, hands: 25000 }, stakes: [{ bb: 2, cur: "$", label: "$1/$2" }], bankroll: 5000, handsPerHour: 30 });
  assert.deepEqual(mine, { wr: 4.2, adj: 3.1, sd: 88, hands: 25000, hph: 30, bb: 2, cur: "$", label: "$1/$2", bankroll: 5000 });
  assert.equal(V.handsPerHour([{ hands: 120, mins: 240 }, { hands: 300, mins: 0 }]), 30);
  assert.equal(V.handsPerHour([{ hands: 10, mins: 20 }]), null, "under an hour of timed play");
});
