// Tests for the review coach (web/js/coach.js, web/js/coachview.js): the board and hand in
// words, the facts of a decision on the solved library, verdicts that match the Drill's grades,
// explanations without holes, preflop charts, and the facts saved with an analyzed hand.
//
// Run from the repo root with: node --test "tests/*.test.mjs"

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

const C = await import(new URL("js/coach.js", WEB));
const CV = await import(new URL("js/coachview.js", WEB));
const D = await import(new URL("js/data.js", WEB));
const H = await import(new URL("js/hands.js", WEB));
const pf = await import(new URL("js/pfpack.js", WEB));
const { grade } = await import(new URL("js/progress.js", WEB));
const { expandClass } = await import(new URL("js/cards.js", WEB));
const { parseHands } = await import(new URL("js/hhparse.js", WEB));

const json = async (path) => JSON.parse(await readFile(new URL(path, WEB), "utf8"));
const NAMES = { btn_vs_bb_srp: { oop: "BB", ip: "BTN" }, bb_vs_btn_3bp: { oop: "BB", ip: "BTN" } };

/** Every hand at a library decision, with the facts the Drill's coach makes for it. */
async function libraryDecision(spot, flop, path) {
  const sol = await D.loadSolution(spot, flop);
  const node = sol.byPath.get(path);
  assert.ok(node, `${spot} ${flop} has a decision at "${path}"`);
  const k = node.actions.length;
  const hands = node.hands
    .map((row, i) => row && row[0] > 0 && { combo: node.combos[i], strat: row.slice(1, 1 + k), ev: row.slice(1 + k, 1 + 2 * k) })
    .filter(Boolean);
  const facts = (combo, chosen) => CV.libraryFacts({ sol, node, combo, board: flop, names: NAMES[spot], chosen, aggressor: "ip" });
  return { sol, node, hands, facts };
}

/** Text an explanation should never show: holes where a number or a word didn't come through. */
function assertClean(expl, where) {
  const all = [expl.headline, ...expl.items.map((it) => it.text)].join(" ");
  assert.doesNotMatch(all, /NaN|undefined|null|Infinity|\[object/, `${where}: ${all}`);
  assert.doesNotMatch(all, /\{(?!(?:[2-9TJQKA][shdc])+\})/, `${where}: a card token that isn't cards: ${all}`);
  for (const it of expl.items) assert.ok(it.text.trim().length > 10, `${where}: the ${it.key} item is empty`);
}

// ---- Words -------------------------------------------------------------------------------------

test("the board in words: texture, flush and straight possibilities, pairs", () => {
  assert.equal(C.textureText("Ks7d2c"), "{Ks7d2c} is dry and king high. It's rainbow, so there are no flush draws. There are no straight draws.");
  assert.match(C.textureText("8c7c5d"), /very wet and low \(eight high\).*two-tone.*A straight is possible with 96/);
  assert.match(C.textureText("9s6s3s"), /monotone: any two spades make a flush/);
  assert.match(C.textureText("KcKd5s"), /The board is paired \(kings\)/);
  assert.match(C.textureText("Jd6s2c5hKc"), /No flush is possible\. A straight is possible with 43\./);
  const t = C.boardTexture("AhKhQh");
  assert.equal(t.suits, 3);
  assert.equal(t.broadways, 3);
  assert.equal(t.example, "JT");
});

test("your hand in words", () => {
  const cases = [
    ["AhKd", "Ks7d2c", "top pair with an ace kicker"],
    ["KhQd", "Ks7d2c", "top pair with a queen kicker"],
    ["AhAd", "Ks7d2c", "an overpair (pocket aces)"],
    ["7s7h", "Ks7d2c", "a set of sevens"],
    ["7h7c", "Jd6s2c", "pocket sevens, between the top two cards"],
    ["Ah2c", "Ks7d2c", "bottom pair (deuces)"],
    ["AsQs", "Ks7s2c", "the nut flush draw"],
    ["Th9h", "8c7c5d", "an open-ended straight draw"],
    ["9h6d", "8c7c5d", "a straight"],
    ["QcJh", "8c7c5d", "queen high with two overcards and a backdoor flush draw"],
    ["QdJh", "8c7c5d", "queen high with two overcards and no draw"],
  ];
  for (const [hand, board, words] of cases) assert.equal(C.describeHand(hand, board), words, `${hand} on ${board}`);
});

test("a hand's mix and actions in words", () => {
  const A = [{ type: "check" }, { type: "bet", pct: 33 }, { type: "bet", pct: 75 }];
  assert.equal(C.mixText(A, [0.87, 0.1, 0.03]), "checks (87%) or bets 33% (10%)");
  assert.equal(C.mixText(A, [0.99, 0.01, 0]), "always checks");
  assert.equal(C.mixText(A, [0.6, 0.3, 0.1], { s3: false }), "check (60%), bet 33% (30%) or bet 75% (10%)");
  assert.equal(C.verb({ type: "raise", to_bb: 22.35 }, true), "raises to 22.35bb");
  assert.equal(C.verb({ type: "allin" }), "go all-in");
  const read = { freq: 0.4, comp: { nuts: 0.05, over: 0, top: 0.27, pair: 0.19, draw: 0.11, air: 0.38 } };
  assert.equal(C.actionRangeText("BTN", { type: "bet", pct: 66 }, read), "BTN makes this 66% bet 40% of the time here, mostly with ace high and air (38%), top pairs (27%) and weaker pairs (19%).");
  assert.match(C.actionRangeText("BB", { type: "check" }, read), /^BB checks 40% of the time here/);
  // A line the solve almost never takes says nothing about the hand.
  assert.equal(C.actionRangeText("BTN", { type: "raise", to_bb: 13 }, { ...read, freq: 0.004 }), "BTN almost never makes this raise here (under 1% of the time), so the solve can't say much about what they have.");
});

test("a turn or river card's effect on your range", () => {
  const chance = { cards: [{ card: 0, equity: [0.5, 0.5] }, { card: 1, equity: [0.6, 0.4] }, { card: 2, equity: [0.4, 0.6] }, { card: 3 }] };
  assert.deepEqual(C.cardChange(chance, 1, "oop"), { before: 0.5, after: 0.6, better: 0, of: 3 });
  assert.deepEqual(C.cardChange(chance, 1, "ip"), { before: 0.5, after: 0.4, better: 2, of: 3 });
  assert.equal(C.cardChange(chance, 3, "oop"), null); // the hand ends on that card: no equity
  assert.equal(C.cardChange({ type: "chance", board: "7c8d2h" }, 1, "oop"), null); // no cards listed
  assert.match(C.boardText("Jd6s2c5h", C.cardChange(chance, 1, "oop")), /The turn \{5h\} makes straights possible, and it helps your range: 50% equity before it, 60% now, the best card for you\.$/);
  assert.match(C.boardText("Jd6s2c5h", C.cardChange(chance, 2, "oop")), /it hurts your range: 50% equity before it, 40% now\.$/);
  assert.equal(C.boardText("Ks7d2c"), C.textureText("Ks7d2c"));
});

// ---- Postflop decisions on the library -----------------------------------------------------------

test("the coach's verdict is the Drill's grade, for every hand and action", async () => {
  let checked = 0;
  for (const [spot, flop, path] of [["btn_vs_bb_srp", "8c7c5d", "Check / Bet 75%"], ["btn_vs_bb_srp", "8c7c5d", "Check"], ["bb_vs_btn_3bp", "Ks7d2c", "Check"]]) {
    const { node, hands, facts } = await libraryDecision(spot, flop, path);
    for (const h of hands.filter((_, i) => i % 7 === 0)) {
      const best = Math.max(...h.ev);
      for (let a = 0; a < node.actions.length; a++) {
        const g = grade(Math.max(0, best - h.ev[a]), node.pot_bb, h.strat[a]);
        const { headline } = C.explainPostflop(facts(h.combo, a));
        if (g.cls === "good") assert.match(headline, /You (?:[^.:,]|\.\d)+(: that's the solver's play|, one of the solver's plays|: the solver (doesn't|rarely does).*worth about the same)\./, `${h.combo} ${a}: ${headline}`);
        else assert.ok(headline.includes(` is ${/^[aeiou]/i.test(g.label) ? "an" : "a"} ${g.label.toLowerCase()}: it gives up `), `${h.combo} ${a} (${g.label}): ${headline}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 100);
});

test("explanations of library decisions have every part, with nothing missing", async () => {
  for (const [spot, flop, path] of [["btn_vs_bb_srp", "8c7c5d", "Check / Bet 33%"], ["btn_vs_bb_srp", "8c7c5d", "Check"], ["bb_vs_btn_3bp", "Ks7d2c", "Check / Bet 33%"]]) {
    const { node, hands, facts } = await libraryDecision(spot, flop, path);
    for (const h of hands.filter((_, i) => i % 11 === 0)) {
      const chosen = h.strat.indexOf(Math.min(...h.strat));
      const f = facts(h.combo, chosen);
      const expl = C.explainPostflop(f);
      assertClean(expl, `${spot} ${flop} "${path}" ${h.combo}`);
      const keys = expl.items.map((it) => it.key);
      for (const k of ["board", "ranges", "hand", "why", "ev"]) assert.ok(keys.includes(k), `${h.combo}: ${k} in ${keys}`);
      assert.ok(keys.includes(node.to_call_bb > 0 ? "price" : "sizing"), `${h.combo}: ${keys}`);
      assert.match(expl.headline, /The solver |the solver /);
    }
  }
});

test("facts of a library decision: the other range from their last action, answers and equity when called", async () => {
  const { sol, node, facts } = await libraryDecision("btn_vs_bb_srp", "8c7c5d", "Check");
  const root = sol.byPath.get("");
  const { other, answers } = C.fromLibrary(sol, node);
  // The BB's range here is its range at the start times how often each hand checks.
  const k = root.actions.length;
  root.hands.forEach((row, i) => {
    const want = row && row[0] > 0 ? row[0] * row[1] : 0;
    const got = other.hands[i] ? other.hands[i][0] : 0;
    assert.ok(Math.abs(want - got) < 1e-3, `${root.combos[i]}: ${got} vs ${want}`);
    if (other.hands[i]) assert.equal(other.hands[i].length, 2); // [reach, equity]
  });
  assert.equal(k, 1); // the library's preflop caller checks every flop to the raiser
  // The BB answers each of the BTN's bets; a check moves to the turn.
  assert.equal(answers.length, node.actions.length);
  assert.notEqual(answers[0].type, "decision");
  for (const j of [1, 2]) assert.equal(answers[j].type, "decision");
  const f = facts("AhKc", 1);
  assert.equal(f.v, C.VERSION);
  assert.equal(f.kind, "post");
  assert.equal(f.street, "flop");
  assert.equal(f.hero, "ip");
  assert.ok(f.answers[1].called > 0 && f.answers[1].called < 1);
  const fold = f.answers[1].kinds.indexOf("fold");
  assert.ok(fold >= 0 && f.answers[1].you[fold] > 0 && f.answers[1].avg[fold] > 0);
  assert.ok(f.block.removed > 0);
  assert.ok(f.unsettled < 0.05, `a settled library node: ${f.unsettled}`);
  // Facts are plain data: they survive saving with an analysis.
  assert.deepEqual(JSON.parse(JSON.stringify(f)), f);
  // The other order of the same cards is the same hand.
  assert.deepEqual(facts("KcAh", 1).hand.strat, f.hand.strat);
});

test("a hand the solver never has at a decision gets its equity and no verdict", async () => {
  // Facing a check-raise, the BTN only has the hands that bet 33%.
  const { node, facts } = await libraryDecision("btn_vs_bb_srp", "8c7c5d", "Check / Bet 33% / Raise 5.4bb");
  const missing = node.combos.find((c, i) => !node.hands[i] || !(node.hands[i][0] > 0));
  assert.ok(missing);
  const expl = C.explainPostflop(facts(missing, 0));
  assert.match(expl.headline, /never has this hand here/);
  assert.ok(!expl.items.some((it) => it.key === "ev" || it.key === "why"));
  assertClean(expl, missing);
});

test("a warning where the solve hasn't settled", async () => {
  const { facts } = await libraryDecision("btn_vs_bb_srp", "8c7c5d", "Check");
  const f = facts("AhKc", 1);
  assert.ok(!C.explainPostflop(f).items.some((it) => it.key === "caution"));
  const rough = { ...f, unsettled: 0.2 };
  const caution = C.explainPostflop(rough).items.find((it) => it.key === "caution");
  assert.match(caution.text, /The solve hasn't settled here: at this decision, hands lose 20% of the pot/);
  const answers = f.answers.map((x, j) => (j === 1 ? { ...x, unsettled: 0.3 } : x));
  assert.match(C.explainPostflop({ ...f, answers }).items[0].text, /in BB's answer to a 33% bet, hands lose 30% of the pot/);
});

test("the board item can be left out, for a street that already shows it", async () => {
  const { facts } = await libraryDecision("btn_vs_bb_srp", "8c7c5d", "");
  const f = facts("QcJh", 0);
  assert.ok(C.explainPostflop(f).items.some((it) => it.key === "board"));
  assert.ok(!C.explainPostflop(f, { board: false }).items.some((it) => it.key === "board"));
});

// ---- Preflop ---------------------------------------------------------------------------------

test("preflop: verdicts are the grades, folding hands are too weak, nothing missing", async () => {
  const pack = await json("data/preflop/100bb-rake.json");
  const S = (n) => pf.SEATS.indexOf(n);
  const spots = [
    [[], S("UTG")],
    [[], S("BTN")],
    [[[S("BTN"), "raise"]], S("BB")],
    [[[S("CO"), "raise"], [S("BTN"), "raise"]], S("CO")],
  ];
  let n = 0;
  for (const [steps, seat] of spots) {
    const history = pf.lineTo(pack, steps, seat);
    const st = pf.walk(pack, history);
    for (let c = 0; c < 169; c += 5) {
      if (!(st.reach[seat][c] > 0)) continue;
      const combo = expandClass(pf.CLASSES[c])[0];
      const freq = pf.classFreqs(st.node, c);
      const ev = pf.classEvs(st.node, c);
      const best = Math.max(...ev);
      for (let a = 0; a < st.node.a.length; a++) {
        const facts = C.preflopFacts({ pack, history, combo, chosen: a });
        assert.equal(facts.kind, "pre");
        const expl = C.explainPreflop(facts);
        assertClean(expl, `${pf.SEATS[seat]} ${pf.CLASSES[c]} ${a}`);
        const g = grade(Math.max(0, best - ev[a]), facts.pot, freq[a]);
        if (g.cls === "good") assert.doesNotMatch(expl.headline, /mistake|blunder/i, expl.headline);
        else assert.match(expl.headline, new RegExp(`is an? ${g.label.toLowerCase()}: it gives up`), expl.headline);
        const fold = st.node.a.findIndex(([kind]) => kind === "fold");
        const plays = ev.some((x, i) => i !== fold && x > 0.005);
        if (fold >= 0 && !plays) assert.match(expl.items.find((it) => it.key === "hand").text, /isn't strong enough to play here/);
        n++;
      }
    }
  }
  assert.ok(n > 100);
});

// ---- On the page -------------------------------------------------------------------------------

test("coach text as HTML: escaped, with cards drawn", () => {
  const html = CV.coachText("With {AhKd} on <b>{Ks7d2c}</b> & more");
  assert.ok(html.includes("&lt;b&gt;") && html.includes("&amp; more"));
  assert.equal((html.match(/class="coach-cards"/g) || []).length, 2);
  assert.ok(!html.includes("{"));
  assert.equal(CV.aggressorOf({ description: "BTN opens 2.5bb, BB 3-bets to 11bb, BTN calls.", oop: "BB", ip: "BTN" }), "oop");
  assert.equal(CV.aggressorOf({ description: "BTN opens 2.5bb, BB calls.", oop: "BB", ip: "BTN" }), "ip");
  assert.equal(CV.aggressorOf({ oop: "BB", ip: "BTN" }), null);
  assert.equal(CV.explain(null), null);
});

test("an analyzed hand keeps the coach's facts, the other player's reads and the cards' effect", async () => {
  const text = await readFile(new URL("../tests/hands/pokerstars.txt", WEB), "utf8");
  const h = parseHands(text).hands[0];
  const pack = await json("data/preflop/100bb-rake.json");
  const setup = H.postflopSpot(h, H.gradePreflop(h, pack), pack);
  // A small fake solve, as in hands.test.mjs: BB checks, BTN (you, AhKd) bets 33%, BB calls, the turn.
  const decision = (player, board, pot, toCall, actions, row) => ({
    type: "decision", player, board, pot_bb: pot, to_call_bb: toCall, actions,
    combos: ["AhKd", "QsQd"], hands: [row, [1, 0.5, 0.5, 1, 1, 0.5]], equity: [0.5, 0.5], ev_bb: [3, 3],
  });
  const flopBets = [{ type: "check" }, { type: "bet", to_bb: 2.15, add_bb: 2.15, pct: 33 }, { type: "bet", to_bb: 4.9, add_bb: 4.9, pct: 75 }];
  const tree = (history) => {
    const key = history.join(",");
    if (key === "") return decision("oop", "7c8d2h", 6.5, 0, flopBets, [1, 0.3, 0.5, 0.2, 2, 2.1, 1.9]);
    if (key === "0") return decision("ip", "7c8d2h", 6.5, 0, flopBets, [1, 0.2, 0.7, 0.1, 3, 3.4, 2.8]);
    if (key === "0,1") return decision("oop", "7c8d2h", 8.65, 2.15, [{ type: "fold" }, { type: "call", add_bb: 2.15 }], [1, 0.4, 0.6, 0, 0, 0]);
    if (key === "0,1,1") {
      return { type: "chance", board: "7c8d2h", pot_bb: 10.8, cards: [{ card: H.cardId("Qs"), equity: [0.4, 0.6] }, { card: H.cardId("2c"), equity: [0.5, 0.5] }] };
    }
    return { type: "terminal", board: "7c8d2h" };
  };
  const asked = [];
  const coach = async (history) => {
    asked.push(history.join(","));
    return { ...tree(history), other: { combos: ["AhKd", "QsQd"], hands: [null, [0.3, 0.55]] }, answers: [{ type: "chance" }, null, null] };
  };
  const r = await H.walkPostflop(h, setup, async (hist) => tree(hist), { coach });
  assert.deepEqual(asked, ["0"]);
  const d = r.decisions[0];
  assert.equal(d.coach.kind, "post");
  assert.equal(d.coach.chosen, d.chosen);
  assert.deepEqual(d.coach.names, { oop: "BB", ip: "BTN" });
  assert.equal(d.coach.aggressor, "ip"); // the BTN opened
  assert.equal(d.coach.combo, "AhKd");
  assertClean(C.explainPostflop(d.coach), "fake");
  // What the BB's check and call say about its hand.
  assert.deepEqual(r.reads.map((x) => [x.street, x.side, x.action.type]), [[1, "oop", "check"], [1, "oop", "call"]]);
  assert.ok(Math.abs(r.reads[0].freq - 0.4) < 1e-9); // (0.3 + 0.5) / 2: both hands check sometimes
  // The turn card: the BTN (you) had 60% on the Qs, against 55% on average.
  assert.deepEqual(r.changes[2], { before: 0.55, after: 0.6, better: 0, of: 2 });
  // Without the coach, the hand is graded the same way.
  const plain = await H.walkPostflop(h, setup, async (hist) => tree(hist));
  assert.equal(plain.decisions[0].coach, undefined);
  assert.equal(plain.decisions[0].grade, d.grade);
});
