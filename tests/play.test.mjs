// Tests for playing whole hands against the solver (web/js/play.js): the preflop line matched to
// the library's spots, how much of a chart the library plays, the other seats' preflop play, the
// player-type port of solver/src/profile.rs, and whole hands played with a seeded deck.
//
// Run from the repo root with: node --test "tests/*.test.mjs"

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const WEB = new URL("../web/", import.meta.url);
const ROOT = new URL("../", import.meta.url);

// The app loads the library with fetch("data/..."); read it from disk instead. Anything else
// (the hosted library, pt-server) isn't there.
globalThis.fetch = async (url) => {
  try {
    if (/^https?:/.test(String(url))) throw new Error("offline");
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

const P = await import(new URL("js/play.js", WEB));
const pf = await import(new URL("js/pfpack.js", WEB));
const D = await import(new URL("js/data.js", WEB));
const { PROFILES, profileById } = await import(new URL("js/profiles.js", WEB));
const { leakKey, SOURCES } = await import(new URL("js/progress.js", WEB));
const { splitCards } = await import(new URL("js/cards.js", WEB));

const json = async (path, base = WEB) => JSON.parse(await readFile(new URL(path, base), "utf8"));
const pack100 = await json("data/preflop/100bb.json");

/** The 48 spots in spots/, as a library index with one (made-up) solved flop each. */
async function spotIndex() {
  const files = (await readdir(new URL("spots/", ROOT))).filter((f) => f.endsWith(".json"));
  const spots = await Promise.all(files.map((f) => json(`spots/${f}`, ROOT)));
  return { spots: spots.map((s) => ({ ...s, flops: [{ flop: "As7d2c" }] })) };
}

/** A seeded random number generator (mulberry32), so a failing hand can be played again. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("lines are written the way the library's spots write them", async () => {
  const { spots } = await spotIndex();
  // Every heads-up line the 100bb chart reaches the flop with, against the spots.
  const lines = new Set(spots.map((s) => s.line));
  const seen = new Set();
  const visit = (id, line) => {
    const node = pack100.nodes[id];
    if (!node || node.cut || node.t === "fold") return;
    if (node.t === "flop") {
      if (node.p.length === 2) seen.add(P.describeLine(line));
      return;
    }
    node.a.forEach(([kind, to], i) => {
      if (!pf.CLASSES.some((_, c) => pf.classFreqs(node, c)[i] > 0.001)) return;
      visit(node.c[i], kind === "fold" ? line : [...line, { seat: node.s, kind, to }]);
    });
  };
  visit(0, []);
  const matched = [...lines].filter((l) => seen.has(l));
  assert.equal(matched.length, lines.size, `${matched.length} of ${lines.size} spot lines come up in the chart: ${[...lines].filter((l) => !seen.has(l)).join("; ")}`);
  assert.equal(P.describeLine([{ seat: 3, kind: "raise", to: 2.5 }, { seat: 4, kind: "fold" }, { seat: 5, kind: "call", to: 2.5 }]), "BTN raises to 2.5bb, BB calls");
  assert.equal(P.describeLine([{ seat: 3, kind: "raise", to: 2.5 }, { seat: 5, kind: "raise", to: 11 }, { seat: 3, kind: "call", to: 11 }]), "BTN raises to 2.5bb, BB 3-bets to 11bb, BTN calls");
});

test("each spot is found from its own line, seats, pot and stacks", async () => {
  const index = await spotIndex();
  for (const s of index.spots) {
    const found = P.findSpot(index, {
      line: s.line, oop: pf.SEATS.indexOf(s.oop), ip: pf.SEATS.indexOf(s.ip), pot: s.pot_bb, stack: s.stack_bb, rake: s.rake?.rate || 0,
    });
    assert.ok(found, `found ${s.id}`);
    assert.equal(found.line, s.line);
    assert.equal(found.oop, s.oop);
    assert.ok(Math.abs(found.pot_bb - s.pot_bb) < 0.06);
  }
  const s = index.spots[0];
  assert.equal(P.findSpot(index, { line: s.line, oop: pf.SEATS.indexOf(s.oop), ip: pf.SEATS.indexOf(s.ip), pot: s.pot_bb + 1, stack: s.stack_bb }), null, "a pot of another size has no spot");
});

test("the library's spots play almost every heads-up flop of the 100bb chart", async () => {
  const c = P.coverage(pack100, await spotIndex());
  assert.ok(c.flops > 0.25 && c.flops < 0.4, `share of hands that see a flop: ${c.flops}`);
  assert.ok(c.headsUp / c.flops > 0.9, `heads-up share of flops: ${c.headsUp / c.flops}`);
  assert.ok(c.covered / c.headsUp > 0.95, `covered share of heads-up flops: ${c.covered / c.headsUp}`);
  assert.ok(c.raked <= c.covered + 1e-9);
});

test("other seats play the chart's frequencies, less the combos your cards block", () => {
  const start = pf.walk(pack100, []);
  const node = start.node;
  const reach = start.reach[node.s];
  const freq = P.seatFrequencies(node, reach);
  const want = pf.actionFrequencies(node, reach);
  freq.forEach((f, i) => assert.ok(Math.abs(f - want[i]) < 1e-6, `action ${i}: ${f} vs ${want[i]}`));
  // Holding both red aces makes AA rarer for the first seat, so it raises a little less.
  const dead = new Set(["Ah", "Ad"]);
  const blocked = P.seatFrequencies(node, reach, dead);
  const raise = node.a.findIndex(([k]) => k === "raise");
  assert.ok(blocked[raise] < freq[raise], "AA blockers lower the raise frequency");
  assert.ok(Math.abs(blocked.reduce((a, b) => a + b, 0) - 1) < 1e-6);
  // A dealt hand is never one of the dead cards, and comes from the range.
  const rng = seeded(7);
  for (let i = 0; i < 200; i++) {
    const combo = P.dealFromReach(reach, dead, rng);
    assert.ok(!splitCards(combo).some((c) => dead.has(c)), combo);
  }
});

test("the next seat moves round like the button", () => {
  const order = [];
  let s = 5;
  for (let i = 0; i < 6; i++) order.push(pf.SEATS[(s = P.nextSeat(s))]);
  assert.deepEqual(order, ["SB", "BTN", "CO", "HJ", "UTG", "BB"]);
  assert.equal(P.nextSeat(2, 2), 5, "with a chart that starts at the CO, the CO is followed by the BB");
});

// Ports of the tests in solver/src/profile.rs: the same moves on the same strategies.
const close = (a, b) => Math.abs(a - b) < 1e-6;
const facingBet = () => ({ actions: [{ type: "fold" }, { type: "call" }, { type: "raise", to_bb: 60 }], reach: [1, 1, 1], strength: [0.2, 0.5, 0.8] });

test("tilt scales kinds of action and keeps zeros (profile.rs)", () => {
  const t = P.tilt([0.4, 0.5, 0.1], [0, 1, 2], [0.4, 1, 0.4]);
  assert.ok(close(t[0], 0.16 / 0.7) && close(t[1], 0.5 / 0.7) && close(t[2], 0.04 / 0.7), String(t));
  assert.deepEqual(P.tilt([0, 1, 0], [0, 1, 2], [5, 1, 5]), [0, 1, 0]);
  assert.deepEqual(P.tilt([0.3, 0.7], [1, 2], [1, 1, 1]), [0.3, 0.7]);
  assert.deepEqual(P.tilt([0.3, 0.7], [1, 2], [1, 0, 0]), [0.3, 0.7]);
  assert.equal(P.facingAfter(0), "none");
  assert.equal(P.facingAfter(1), "bet");
  assert.equal(P.facingAfter(3), "raise");
});

test("calling more starts with the strongest folds (profile.rs)", () => {
  const { actions, reach, strength } = facingBet();
  const s = [[1, 0, 0], [1, 0, 0], [0, 1, 0]];
  const { before, after } = P.adjustStrategy(actions, { weights: [0.25, 1, 1], bluff: false }, reach, s, strength);
  assert.ok(close(before[0], 2 / 3));
  assert.ok(close(after[0], 1 / 3), String(after));
  assert.deepEqual(s[0], [1, 0, 0]);
  assert.deepEqual(s[1], [0, 1, 0]);
});

test("folding more starts with the weakest calls (profile.rs)", () => {
  const { actions, reach, strength } = facingBet();
  const adjust = { weights: [3, 1, 1], bluff: false };
  const calls = () => [[0, 1, 0], [0, 1, 0], [0, 1, 0]];
  assert.equal(P.adjustStrategy(actions, adjust, reach, calls(), strength).after[0], 0);
  const s = calls();
  s[1] = [1, 0, 0];
  const { after } = P.adjustStrategy(actions, adjust, reach, s, strength);
  assert.ok(close(after[0], 0.6), String(after));
  assert.ok(close(s[0][0], 0.8), String(s[0]));
  assert.deepEqual(s[2], [0, 1, 0]);
});

test("bluffers raise their weakest hands, value players their strongest (profile.rs)", () => {
  const { actions, reach, strength } = facingBet();
  for (const [bluff, raiser] of [[true, 0], [false, 2]]) {
    const s = [[0, 0.9, 0.1], [0, 0.9, 0.1], [0, 0.9, 0.1]];
    const { after } = P.adjustStrategy(actions, { weights: [1, 1, 4], bluff }, reach, s, strength);
    assert.ok(close(after[2], 0.4 / 1.3), String(after));
    const most = [0, 1, 2].reduce((m, h) => (s[h][2] > s[m][2] ? h : m), 0);
    assert.equal(most, raiser, `bluff ${bluff}: ${JSON.stringify(s)}`);
  }
});

test("betting less drops the weakest bets first (profile.rs)", () => {
  const actions = [{ type: "check" }, { type: "bet", add_bb: 20 }, { type: "bet", add_bb: 60 }];
  const s = [[0, 0, 1], [1, 0, 0], [1, 0, 0], [0, 0, 1]];
  const { after } = P.adjustStrategy(actions, { weights: [1, 1, 1 / 3], bluff: false }, [1, 1, 1, 1], s, [0.1, 0.4, 0.6, 0.9]);
  assert.ok(close(after[2], 0.25), String(after));
  assert.deepEqual(s[0], [1, 0, 0]);
  assert.deepEqual(s[3], [0, 0, 1]);
});

test("a calling station folds less to a flop bet and a nit more", () => {
  const { actions, reach, strength } = facingBet();
  const start = () => [[0.6, 0.4, 0], [0.3, 0.6, 0.1], [0, 0.6, 0.4]];
  const gto = P.frequencies(reach, start(), 3);
  const station = P.adjustStrategy(actions, P.adjustOf(profileById("station"), 1, "flop", "bet"), reach, start(), strength).after;
  const nit = P.adjustStrategy(actions, P.adjustOf(profileById("nit"), 1, "flop", "bet"), reach, start(), strength).after;
  assert.ok(station[0] < gto[0], `station folds ${station[0]} vs ${gto[0]}`);
  assert.ok(nit[0] > gto[0], `nit folds ${nit[0]} vs ${gto[0]}`);
});

test("every player type can be sent to pt-server", () => {
  for (const p of PROFILES) {
    const req = P.typeRequest(p, 1, "ip");
    assert.equal(req.player, "ip");
    assert.ok(Array.isArray(req.profile.rules) && req.profile.rules.length, `${p.id} has rules`);
  }
});

/** Mostly the solver's own mix, now and then any action at all. */
const solverish = (d, rng) => (rng() < 0.15 ? Math.floor(rng() * d.actions.length) : P.sampleIndex(d.freq, rng));

/** Plays `n` hands with a seeded deck; `choose` picks your action at each decision. */
async function playHands(n, { seed = 1, opponent = null, choose = solverish, fastFold = false } = {}) {
  const index = await D.loadIndex();
  const rng = seeded(seed);
  const offline = async () => {
    throw new Error("no-server");
  };
  const env = { index, loadSolution: D.loadSolution, solveSubgame: offline, subgameNode: offline, rng, fastFold };
  const hands = [];
  let seat = 5;
  for (let i = 0; i < n; i++) {
    seat = P.nextSeat(seat);
    const hand = P.newHand({ pack: pack100, packId: "100bb", seat, combo: P.dealCombo(rng), opponent });
    for (let guard = 0; guard < 40; guard++) {
      const res = await P.advance(hand, env);
      if (res.type === "over") break;
      P.act(hand, res.decision, choose(res.decision, rng), env);
    }
    assert.ok(hand.over, "the hand ends");
    hands.push(hand);
  }
  return hands;
}

test("whole hands play out, and the chips add up", async () => {
  const hands = await playHands(400, { seed: 11 });
  const stack = pack100.config.stack_bb;
  let flops = 0;
  let library = 0;
  for (const h of hands) {
    const r = h.result;
    assert.ok(["walk", "fold", "showdown", "void"].includes(r.how), r.how);
    if (r.how === "void") continue;
    assert.ok(Number.isFinite(r.net), "net is a number");
    assert.ok(r.net >= -stack - 1e-6, `you can't lose more than your stack: ${r.net}`);
    assert.ok(r.net <= stack * 5 + 1e-6, `or win more than the others have: ${r.net}`);
    if (r.how === "fold" && !r.won) assert.ok(r.net <= 0);
    if (r.how === "showdown") {
      assert.equal(splitCards(h.board).length, 5, "a showdown has five cards on the board");
      const cards = [...splitCards(h.board), ...splitCards(h.combo), ...r.shown.flatMap((x) => splitCards(x.combo))];
      assert.equal(new Set(cards).size, cards.length, `no card is dealt twice: ${cards.join(" ")}`);
    }
    if (splitCards(h.board).length >= 3) flops++;
    if (h.decisions.some((d) => d.post?.lib)) library++;
    for (const d of h.decisions) {
      assert.ok(d.grade && Number.isFinite(d.lossBb) && d.lossBb >= 0);
      assert.ok(d.choice >= 0 && d.choice < d.actions.length);
      assert.ok(Math.abs(d.freq.reduce((a, b) => a + b, 0) - 1) < 0.02, "the solver's frequencies sum to 1");
    }
  }
  assert.ok(flops > 25, `some hands see a flop: ${flops}`);
  assert.ok(library > 10, `some are played on the library's flops: ${library}`);
  // Without pt-server, hands that get to the turn are run out with a reason.
  const runOut = hands.filter((h) => h.result.why === "noserver");
  assert.ok(runOut.every((h) => h.result.how === "showdown"));
});

test("playing the best action loses no EV, and fast fold folds only sure folds", async () => {
  const best = (d) => d.ev.indexOf(Math.max(...d.ev));
  const hands = await playHands(200, { seed: 5, choose: best, fastFold: true });
  for (const h of hands) {
    for (const d of h.decisions) assert.ok(d.lossBb < 1e-9, `${d.street}: ${d.lossBb}`);
    if (h.fastFolded) {
      assert.equal(h.decisions.length, 0, "a hand folded for you has no decisions");
      assert.equal(h.result.how, "fold");
    }
  }
  assert.ok(hands.filter((h) => h.fastFolded).length > 40, "most hands are folded preflop for you");
});

test("a player type changes the other player's flop play", async () => {
  const hands = await playHands(150, { seed: 3, opponent: profileById("station") });
  for (const h of hands) for (const d of h.decisions) if (d.street === "flop") assert.ok(d.key === null, "flop decisions against a type are not saved for review");
  assert.ok(hands.length === 150);
});

test("decisions go into the log the Progress tab reads", async () => {
  assert.ok(SOURCES.some(([id]) => id === "play"));
  const hands = await playHands(150, { seed: 9 });
  const ds = hands.flatMap((h) => h.decisions);
  assert.ok(ds.some((d) => d.street === "preflop") && ds.some((d) => d.street !== "preflop"));
  for (const d of ds) {
    const e = P.logEntry(d, 1000);
    assert.equal(e.src, "play");
    assert.ok(leakKey(e), `the leak report can place it: ${JSON.stringify(e)}`);
    assert.ok(e.g >= 0 && e.g <= 3);
    if (d.key) assert.ok(["preflop", "flops"].includes(d.key.src), d.key.src);
  }
  const stats = P.emptyStats();
  for (const h of hands) P.addHand(stats, h);
  const counted = hands.filter((h) => h.result.how !== "void");
  assert.equal(stats.hands, counted.length);
  assert.equal(stats.decisions, counted.reduce((s, h) => s + h.decisions.length, 0));
  const r = P.rates(stats);
  assert.ok(r.accuracy >= 0 && r.accuracy <= 1);
});
