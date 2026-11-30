// Tests for the solution library: canonical flops (web/js/flops.js, which must agree with
// scripts/flops.py), the packed files in web/data/library and reading them back (web/js/data.js).
//
// Run from the repo root with: node --test tests/

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const WEB = new URL("../web/", import.meta.url);

// The app loads the library with fetch("data/..."); read it from disk instead.
globalThis.fetch = async (url) => {
  try {
    const buf = await readFile(new URL(url, WEB));
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(buf.toString("utf8")),
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    };
  } catch {
    return { ok: false, status: 404, json: async () => ({}) };
  }
};

const F = await import(new URL("js/flops.js", WEB));
const D = await import(new URL("js/data.js", WEB));

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const ORDER = (await readFile(new URL("../flops/library.txt", import.meta.url), "utf8"))
  .split("\n")
  .map((l) => l.split("#")[0].trim())
  .filter(Boolean)
  .map((l) => {
    const [flop, count, gain] = l.split(/\s+/);
    return { flop, count: Number(count), gain: Number(gain) };
  });
const index = await D.loadIndex();
const solvedSpots = index.spots.filter((s) => s.flops.length);

/** How often each of a player's combos gets to a node: its starting weight times the player's
 * own strategy at their last decision on the way, read from the rows of that decision. */
function reachAt(sol, node, player) {
  for (let d = node.path.length - 1; d >= 0; d--) {
    const up = sol.byPath.get(node.path.slice(0, d).join(" / "));
    assert.ok(up, node.key);
    if (up.player !== player) continue;
    const a = up.labels.indexOf(node.path[d]);
    assert.ok(a >= 0, node.key);
    return up.hands.map((row) => (row ? row[0] * row[1 + a] : 0));
  }
  return Array.from(sol.reach.get("")[player]);
}

const shareCard = (a, b) => a.slice(0, 2) === b.slice(0, 2) || a.slice(0, 2) === b.slice(2) || a.slice(2) === b.slice(0, 2) || a.slice(2) === b.slice(2);

// ---- Flops up to suits ---------------------------------------------------------------------

test("1,755 canonical flops, the same ones and counts as scripts/flops.py", () => {
  const deck = [];
  for (const r of "AKQJT98765432") for (const s of "shdc") deck.push(r + s);
  const counts = new Map();
  for (let a = 0; a < 52; a++) {
    for (let b = a + 1; b < 52; b++) {
      for (let c = b + 1; c < 52; c++) {
        const { canon } = F.canonicalFlop([deck[a], deck[b], deck[c]]);
        counts.set(canon, (counts.get(canon) || 0) + 1);
      }
    }
  }
  assert.equal(counts.size, 1755);
  assert.equal(ORDER.length, 1755);
  assert.equal(sum(ORDER.map((o) => o.count)), 22100);
  for (const { flop, count } of ORDER) assert.equal(counts.get(flop), count, flop);
  // Each flop in the solving order cuts the distance less than the one before it.
  for (let i = 1; i < ORDER.length; i++) assert.ok(ORDER[i].gain <= ORDER[i - 1].gain + 1e-6, ORDER[i].flop);
});

test("a flop's canonical form and the suit renaming both ways", () => {
  assert.deepEqual(F.parseFlop("kh 8D,3c"), ["Kh", "8d", "3c"]);
  assert.equal(F.parseFlop("KhKh3c"), null);
  assert.equal(F.parseFlop("Kh8x3c"), null);
  assert.equal(F.parseFlop("Kh8d"), null);
  assert.equal(F.canonicalFlop("Kh8d3c").canon, "Ks8h3d");
  assert.equal(F.canonicalFlop("2c2d2h").canon, "2s2h2d");
  assert.equal(F.canonicalFlop("4h8hQs").canon, "Qs8h4h");
  for (const flop of ["Kh8d3c", "2c2d2h", "AcKcQc", "9h9s4h", "7d6d5s", "Td4c4d", "3h2hAh"]) {
    const { canon, map } = F.canonicalFlop(flop);
    const there = F.renameSuits(flop, map);
    assert.deepEqual(F.parseFlop(there).sort(), F.parseFlop(canon).sort(), flop);
    assert.equal(F.renameSuits(there, F.invertMap(map)), flop);
    assert.equal(F.canonicalFlop(canon).canon, canon);
  }
  assert.equal(F.orderCombo("2cAs"), "As2c");
  assert.equal(F.orderCombo("KdKs"), "KsKd");
});

test("the closest solved flop to one that isn't solved", () => {
  assert.equal(F.nearestFlop("Ks8h3d", ["As7h2d", "Ks8h3d"]), "Ks8h3d");
  // Another dry king-high flop is closer than a monotone or a paired one.
  assert.equal(F.nearestFlop("Ks8h3d", ["KsTs5s", "Ks9h2d", "8s8h3d"]), "Ks9h2d");
  // A paired board goes to a paired board.
  assert.equal(F.nearestFlop("7s7h2d", ["Ks9h2d", "8s8h3d", "As7h2d"]), "8s8h3d");
});

test("every flop counts toward exactly one solved flop", () => {
  const solved = ORDER.slice(0, 25).map((o) => o.flop);
  const shares = F.flopShares(solved, ORDER.map((o) => [o.flop, o.count]));
  assert.equal(shares.size, solved.length);
  assert.ok(Math.abs(sum([...shares.values()]) - 1) < 1e-12);
  for (const o of ORDER.slice(0, 25)) assert.ok(shares.get(o.flop) >= o.count / 22100 - 1e-12, o.flop);
});

test("shuffled suits: the same flop up to suits, cards in the usual order", () => {
  assert.equal(F.sortFlop("4h8sQs"), "Qs8s4h");
  assert.equal(F.sortFlop("KcKs2d"), "KsKc2d");
  for (const flop of ["Qs8s4h", "9s6h3d", "AsAhKs", "7s7h7d", "JsTs9s"]) {
    const seen = new Set();
    for (let i = 0; i < 60; i++) {
      const f = F.shuffleSuits(flop);
      assert.equal(F.canonicalFlop(f).canon, flop, f);
      assert.equal(F.sortFlop(f), f);
      seen.add(f);
    }
    assert.ok(seen.size > 1, flop);
  }
});

// ---- The library -----------------------------------------------------------------------------

test("the index lists every spot with its solved flops", () => {
  assert.equal(index.format, 1);
  assert.equal(index.flops.length, 1755);
  assert.ok(index.spots.length >= 10);
  for (const spot of index.spots) {
    for (const key of ["id", "name", "oop", "ip", "aggressor", "pot_type", "share", "pot_bb", "stack_bb", "ranges", "bets", "rake"]) {
      assert.ok(key in spot, `${spot.id} has no ${key}`);
    }
    for (const { flop } of spot.flops) {
      assert.equal(F.canonicalFlop(flop).canon, flop, `${spot.id} ${flop}`);
      assert.ok(spot.solved.has(flop));
    }
  }
  assert.ok(solvedSpots.length >= 1, "nothing is solved yet: run scripts/build_library.py");
});

test("a solved flop reads back whole: who gets where, and how often", async () => {
  for (const spot of solvedSpots) {
    const flop = spot.flops[0].flop;
    const sol = await D.loadSolution(spot.id, flop);
    assert.equal(sol.flop, flop);
    assert.equal(sol.spot, spot.id);
    assert.ok(sol.root && sol.root.path.length === 0);
    assert.ok(sol.exploitability_pct < 1, `${spot.id} ${flop}`);
    for (const node of sol.nodes) {
      const where = `${spot.id} ${flop} ${node.key || "root"}`;
      const k = node.actions.length;
      assert.equal(node.hands.length, sol.hands[node.player].length, where);
      const expected = reachAt(sol, node, node.player);
      const other = node.player === "oop" ? "ip" : "oop";
      const theirs = reachAt(sol, node, other);
      const against = sol.hands[other].filter((_, i) => theirs[i] > 0.005);
      let present = 0;
      node.hands.forEach((row, i) => {
        if (!row) {
          // No data: the combo doesn't get here (the solver leaves out reach under 1e-4; the
          // strategies, stored in 255ths, are off by up to 1/510 each), or every hand the other
          // player can have here holds one of its cards.
          const c = node.combos[i];
          assert.ok(expected[i] <= 0.005 || against.every((o) => shareCard(o, c)), `${where}: ${c} gets here ${expected[i]}`);
          return;
        }
        present++;
        assert.equal(row.length, 2 + 2 * k, where);
        assert.ok(Math.abs(row[0] - expected[i]) < 3e-4, `${where}: ${node.combos[i]} ${row[0]} vs ${expected[i]}`);
        assert.ok(Math.abs(sum(row.slice(1, 1 + k)) - 1) < 2e-3 * k, `${where}: ${node.combos[i]}`);
        assert.ok(row[1 + 2 * k] >= 0 && row[1 + 2 * k] <= 1, where);
      });
      // Every decision with more than one option has hands that reach it, unless no hand takes
      // the action before it.
      if (node.path.length === 0) assert.ok(present > 50, where);
    }
  }
});

test("any flop in any suits reads from its canonical solve", async () => {
  const spot = solvedSpots[0];
  const canon = spot.flops[0].flop;
  const swap = { s: "h", h: "s", d: "c", c: "d" };
  const flop = F.renameSuits(canon, swap);
  const found = D.findFlop(spot, flop);
  assert.equal(found.canon, canon);
  assert.ok(found.solved);
  assert.equal(found.nearest, canon);
  assert.ok(D.hasFlop(spot, flop));
  const a = await D.loadSolution(spot.id, canon);
  const b = await D.loadSolution(spot.id, flop);
  assert.equal(b.flop, flop);
  assert.equal(b.canon.flop, canon);
  const back = b.canon.fromCanon;
  for (const node of a.nodes) {
    const other = b.byPath.get(node.key);
    const pos = new Map(other.combos.map((c, i) => [c, i]));
    node.combos.forEach((c, i) => {
      const j = pos.get(F.orderCombo(F.renameSuits(c, back)));
      assert.ok(j !== undefined, c);
      assert.deepEqual(other.hands[j], node.hands[i]);
    });
  }
  // Turn cards are renamed too.
  for (let t = 0; t < a.turns.length; t++) {
    assert.deepEqual(b.turns[t].cards.map((c) => c.card), a.turns[t].cards.map((c) => F.renameSuits(c.card, back)));
  }
  // A flop that isn't solved points at the closest one that is. (The last flop in solving
  // order: one the index doesn't list yet may be on disk while the library is being built.)
  const unsolved = [...ORDER].reverse().find((o) => !spot.solved.has(o.flop));
  if (unsolved) {
    const miss = D.findFlop(spot, unsolved.flop);
    assert.equal(miss.solved, false);
    assert.ok(spot.solved.has(miss.nearest));
    await assert.rejects(D.loadSolution(spot.id, unsolved.flop));
  }
});

test("turn reports: every turn card after each flop line that sees one", async () => {
  for (const spot of solvedSpots) {
    const flop = spot.flops[0].flop;
    const sol = await D.loadSolution(spot.id, flop);
    const board = F.parseFlop(flop);
    assert.ok(sol.turns.length >= 2, `${spot.id} ${flop}`);
    let attached = 0;
    for (const node of sol.nodes) attached += node.turns.filter(Boolean).length;
    assert.equal(attached, sol.turns.length, `${spot.id} ${flop}`);
    for (const t of sol.turns) {
      const where = `${spot.id} ${flop} ${t.path.join(" / ")}`;
      assert.ok(t.cards.length > 30 && t.cards.length <= 49, where);
      for (const c of t.cards) {
        assert.ok(!board.includes(c.card), where);
        const k = (c.actions || t.actions).length;
        assert.equal(c.freq.length, k, where);
        assert.ok(Math.abs(sum(c.freq) - 1) < 0.01, `${where} ${c.card}`);
        assert.equal(c.equity.length, 2, where);
        assert.ok(Math.abs(c.equity[0] + c.equity[1] - 1) < 0.01, `${where} ${c.card}`);
      }
    }
  }
});

test("a file that isn't from the library is refused", () => {
  assert.throws(() => D.decodeLibraryFile(new TextEncoder().encode("{\"nodes\":[]}")), /Not a library file/);
});

test("the hosted library fills in spots the local one lacks or has fewer flops of", () => {
  const spot = (id, n) => ({ id, flops: Array.from({ length: n }, (_, i) => ({ flop: `f${i}` })) });
  const local = { format: 1, spots: [spot("a", 5), spot("b", 3)], flops: [] };
  const hosted = { format: 1, spots: [spot("a", 2), spot("b", 9), spot("c", 1)], flops: [] };
  const merged = D.mergeIndexes(local, hosted, "https://example.test/lib");
  const byId = Object.fromEntries(merged.spots.map((s) => [s.id, s]));
  assert.equal(byId.a.flops.length, 5);
  assert.equal(byId.a.base, undefined); // stays local
  assert.equal(byId.b.flops.length, 9);
  assert.equal(byId.b.base, "https://example.test/lib");
  assert.equal(byId.c.base, "https://example.test/lib");
  assert.equal(D.mergeIndexes(local, null), local);
});

test("format 2 indexes keep a count instead of the flop list, and every spot gets a family and depth", () => {
  const index = D.normalizeIndex({
    format: 2,
    flops: [["AsKdQc", 24], ["7h5d2c", 24], ["9s9h4d", 12]],
    spots: [
      { id: "btn_vs_bb_srp", count: 2 },
      { id: "btn_vs_bb_srp_150bb", depth_bb: 150, family: "btn_vs_bb_srp", flops: ["9s9h4d"] },
      { id: "old_spot", flops: [{ flop: "AsKdQc", exploitability_pct: 0.4 }] },
    ],
  });
  const [a, b, c] = index.spots;
  assert.deepEqual(a.flops.map((f) => f.flop), ["AsKdQc", "7h5d2c"]);
  assert.equal(a.family, "btn_vs_bb_srp");
  assert.equal(a.depth_bb, 100);
  assert.deepEqual(b.flops, [{ flop: "9s9h4d" }]);
  assert.equal(c.flops[0].exploitability_pct, 0.4);
  assert.equal(c.family, "old_spot");
});

test("the lookup picks the closest solved depth on a log scale and labels it", () => {
  const spot = (depth) => ({ id: `x_${depth}bb`, name: "BTN vs BB", family: "btn_vs_bb_srp", depth_bb: depth, flops: [{ flop: "AsKdQc" }] });
  const index = { spots: [spot(40), spot(100), spot(150), spot(200), { ...spot(260), flops: [] }] };
  assert.equal(D.lookupSpot(index, "btn_vs_bb_srp", 102).match, "exact");
  const near = D.lookupSpot(index, "btn_vs_bb_srp", 128);
  assert.equal(near.depth, 150); // log(150/128) < log(128/100)
  assert.equal(near.match, "near");
  assert.match(near.label, /Solved at 150bb\. Your hand was 128bb\./);
  assert.equal(D.lookupSpot(index, "btn_vs_bb_srp", 300).depth, 200); // 260bb has nothing solved
  assert.equal(D.lookupSpot(index, "btn_vs_bb_srp", 20).match, "outside");
  assert.equal(D.lookupSpot(index, "co_vs_bb_srp", 100), null);
  assert.equal(D.nearestDepth(69), 60);
  assert.equal(D.nearestDepth(70), 80); // the log midpoint of 60 and 80 is 69.3
  assert.equal(D.mixWeight(D.ASSUMED_DEPTH_MIX, 110), D.ASSUMED_DEPTH_MIX[100]);
});
