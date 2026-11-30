// Tests for the table-side cheat sheets (web/js/cheatsheet.js): short range notation, the
// simplified chart, the player-type rules of thumb and what they cost.
//
// Run from the repo root with: node --test "tests/*.test.mjs"

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as S from "../web/js/cheatsheet.js";
import * as pf from "../web/js/pfpack.js";
import { parseRange } from "../web/js/cards.js";

const pack = (id) => JSON.parse(readFileSync(new URL(`../web/data/preflop/${id}.json`, import.meta.url), "utf8"));
const RAKE = pack("100bb-rake");
const STRADDLE = pack("100bb-straddle");
const set = (list) => new Set(list);

test("ranges are written the short way", () => {
  assert.equal(S.shortRange(set(["AA", "KK", "QQ"])), "QQ+");
  assert.equal(S.shortRange(set(["99", "88", "77", "22"])), "99-77, 22");
  assert.equal(S.shortRange(set(["AKs", "AQs", "AJs", "A5s", "A4s"])), "AJs+, A5s-A4s");
  assert.equal(S.shortRange(set(["KQo", "KJo", "QJs"])), "QJs, KJo+");
  assert.equal(S.shortRange(set(["T9s"])), "T9s");
  assert.equal(S.shortRange(set([])), "");
  // Every class of a range comes back from its short form.
  const sh = S.buildSheet(RAKE);
  for (const s of sh.spots) {
    const raise = S.classesOf(s, "raise");
    const text = S.shortRange(raise);
    if (!text) continue;
    const back = parseRange(text);
    const classes = new Set([...back].filter(([, w]) => w > 0).map(([k]) => k));
    assert.deepEqual([...classes].sort(), [...raise].sort(), `${s.name}: ${text}`);
  }
});

test("a sheet has every open, every answer to an open and every answer to a 3-bet", () => {
  const sh = S.buildSheet(RAKE);
  const count = (g) => sh.spots.filter((s) => s.group === g).length;
  assert.equal(count("open"), 5);
  assert.equal(count("vsOpen"), 15);
  assert.equal(count("vs3bet"), 15);
  // In a straddled game UTG has posted, so HJ is the first to open and the straddle can open
  // when folded to.
  const st = S.buildSheet(STRADDLE);
  assert.deepEqual(st.spots.filter((s) => s.group === "open").map((s) => s.name), ["HJ first in", "CO first in", "BTN first in", "SB first in", "BB first in"]);
});

test("the simple sheet plays each hand the way the chart plays it most, and costs almost nothing", () => {
  const sh = S.buildSheet(RAKE);
  const btn = sh.spots.find((s) => s.name === "BTN first in");
  const at = pf.walk(RAKE, btn.history);
  const freq = pf.actionFrequencies(at.node, at.reach[3]);
  const raise = at.node.a.findIndex(([k]) => k === "raise");
  assert.ok(Math.abs(btn.share.raise - freq[raise]) < 0.03, `simple ${btn.share.raise} vs chart ${freq[raise]}`);
  assert.equal(btn.plays.get(pf.CLASS_INDEX.get("AA")), "raise");
  assert.equal(btn.plays.get(pf.CLASS_INDEX.get("72o")), "fold");
  assert.equal(btn.label, "Open to 2.5bb");
  assert.ok(sh.cost >= 0 && sh.cost < 0.1, `simplifying costs ${sh.cost}bb per 100`);
  // Only hands that get there are on the grid: the BTN facing a 3-bet only has its opens.
  const vs3 = sh.spots.find((s) => s.name === "BTN open vs BB 3-bet");
  assert.ok(!vs3.plays.has(pf.CLASS_INDEX.get("72o")));
  assert.match(vs3.label, /^4-bet/);
});

test("against a nit you steal more; against a station you 3-bet for value only", () => {
  const gto = S.buildSheet(RAKE);
  const nit = S.buildSheet(RAKE, "nit");
  const station = S.buildSheet(RAKE, "station");
  const spot = (sh, name) => sh.spots.find((s) => s.name === name);
  // Steals from the CO, BTN and SB widen by about a third; UTG is as charted.
  for (const name of ["CO first in", "BTN first in", "SB first in"]) {
    const ratio = spot(nit, name).share.raise / spot(gto, name).share.raise;
    assert.ok(ratio > 1.25 && ratio < 1.45, `${name}: ${ratio}`);
  }
  assert.equal(spot(nit, "UTG first in").share.raise, spot(gto, "UTG first in").share.raise);
  // Value 3-bets: against a station the BB's 3-bets are its strongest hands, no wheel-ace bluffs.
  const bb = spot(station, "BB vs BTN open");
  const order = S.strengthOrder(RAKE);
  const rank = new Map(order.map((c, i) => [c, i]));
  const worst3bet = Math.max(...[...bb.plays].filter(([, k]) => k === "raise").map(([c]) => rank.get(c)));
  const bestCall = Math.min(...[...bb.plays].filter(([, k]) => k === "call").map(([c]) => rank.get(c)));
  assert.ok(worst3bet < bestCall, "every 3-bet is stronger than every call");
  assert.equal(bb.plays.get(pf.CLASS_INDEX.get("AA")), "raise");
  // Rules of thumb cost something if the player is really a solver, and the sheet says so.
  assert.ok(nit.cost > gto.cost && station.cost > gto.cost);
  assert.ok(nit.why.length && nit.postflop.length);
  // Types that only differ after the flop keep the chart before it.
  const turn = S.buildSheet(RAKE, "turnfolder");
  assert.equal(turn.cost, gto.cost);
  assert.equal(turn.why.length, 0);
  assert.ok(turn.postflop.length);
});
