// Tests for sizing tells (web/js/sizing.js): bet, raise and open sizes measured from hand
// histories, matched with the hands shown down, and the reads made from them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHand } from "../web/js/hhparse.js";
import * as S from "../web/js/sizing.js";

/** A PokerStars hand at $0.25/$0.50: Hero on the button, Sam and Bob in the blinds. */
function stars(id, lines, summary = ["Total pot $1 | Rake $0"]) {
  return parseHand([
    `PokerStars Hand #${id}:  Hold'em No Limit ($0.25/$0.50 USD) - 2026/11/20 20:${String(id % 60).padStart(2, "0")}:00 ET`,
    "Table 'Test' 6-max Seat #1 is the button",
    "Seat 1: Hero ($50 in chips)", "Seat 2: Sam ($50 in chips)", "Seat 3: Bob ($50 in chips)",
    "Seat 4: Ute ($50 in chips)", "Seat 5: Hal ($50 in chips)", "Seat 6: Cora ($50 in chips)",
    "Sam: posts small blind $0.25", "Bob: posts big blind $0.50",
    "*** HOLE CARDS ***", "Dealt to Hero [Ah Kd]",
    ...lines, "*** SUMMARY ***", ...summary,
  ].join("\n")).hand;
}

const opened = ["Ute: folds", "Hal: folds", "Cora: folds", "Hero: raises $0.75 to $1.25", "Sam: folds", "Bob: calls $0.75"];

/** Hero opens, Bob calls; Hero bets the flop, Bob raises 3x, Hero calls; Bob bets the turn small and shows a set. */
const raised = (id) => stars(id, [...opened,
  "*** FLOP *** [Kc 7d 2s]", "Bob: checks", "Hero: bets $1.75", "Bob: raises $3.50 to $5.25", "Hero: calls $3.50",
  "*** TURN *** [Kc 7d 2s] [9h]", "Bob: bets $4", "Hero: calls $4",
  "*** RIVER *** [Kc 7d 2s 9h] [3c]", "Bob: checks", "Hero: checks",
  "*** SHOW DOWN ***", "Bob: shows [7h 7c] (three of a kind, Sevens)", "Hero: mucks hand", "Bob collected $25.50 from pot"]);

/** Bob bets the river into a checked-down pot (5.5bb): `cards` and the bet in dollars; Hero calls or folds. */
const river = (id, cards, bet, call = true) => stars(id, [...opened,
  "*** FLOP *** [Kc 7d 2s]", "Bob: checks", "Hero: checks", "*** TURN *** [Kc 7d 2s] [9h]", "Bob: checks", "Hero: checks",
  "*** RIVER *** [Kc 7d 2s 9h] [3c]", `Bob: bets $${bet}`,
  ...(call ? [`Hero: calls $${bet}`, "*** SHOW DOWN ***", `Bob: shows [${cards}]`, "Hero: shows [Ah Kd]", "Bob collected $10 from pot"]
    : ["Hero: folds", `Uncalled bet ($${bet}) returned to Bob`, "Bob collected $2.65 from pot", `Bob: shows [${cards}]`])]);

/** A seeded random number generator (mulberry32). */
function seeded(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Synthetic events: `n` bets of `frac` on `street` with hands of `group`. */
const bets = (n, frac, group, street = 1, players = 2) => Array.from({ length: n }, () => ({ kind: "bet", street, frac, players, allin: false, group }));
const raises = (n, x, group) => Array.from({ length: n }, () => ({ kind: "raise", street: 1, x, frac: x - 1, players: 2, allin: false, group }));

test("sizes: bets as a share of the pot, raises as a multiple, opens in big blinds", () => {
  const ev = S.sizingEvents(raised(1));
  assert.deepEqual(ev.map((e) => `${e.name} ${e.kind} ${e.street}`), ["Hero open 0", "Hero bet 1", "Bob raise 1", "Bob bet 2"]);
  const [open, bet, raise, turn] = ev;
  assert.equal(open.pos, "BTN");
  assert.equal(open.to, 2.5);
  assert.equal(open.limpers, 0);
  assert.equal(open.cls, "AKo");
  assert.equal(open.premium, true);
  // The pot is 5.5bb on the flop: 1.5 in blinds, Hero's 2.5 and Bob's call of 1.5 more.
  assert.equal(bet.pot, 5.5);
  assert.equal(bet.frac, 0.636);
  assert.equal(bet.called, false); // raised, not called
  assert.equal(bet.group, "strong"); // your own hand is always known: top pair, top kicker
  assert.equal(raise.x, 3);
  assert.equal(raise.frac, 0.56); // adds 7bb over a call, into 12.5bb
  assert.equal(raise.called, true);
  assert.equal(raise.cat, "strong"); // a set
  assert.equal(turn.frac, 0.302);
  assert.equal(turn.group, "strong");
});

test("another player's hand counts only when their bet was called and shown down", () => {
  const called = S.sizingEvents(river(2, "Qh Jh", "0.90"));
  assert.equal(called.at(-1).group, "weak");
  assert.equal(called.at(-1).frac, 0.327);
  // Bob shows after Hero folds: that hand isn't a fair sample, so it isn't used.
  const shownAnyway = S.sizingEvents(river(3, "Qh Jh", "2.75", false));
  assert.equal(shownAnyway.at(-1).called, false);
  assert.equal(shownAnyway.at(-1).group, undefined);
});

test("the rank test: within each street, with ties, and nothing without both kinds", () => {
  const items = (stratum, sizes, strong) => sizes.map((size) => ({ stratum, size, strong }));
  const clean = S.rankTest([...items(1, [1, 1, 1], true), ...items(1, [0.5, 0.5, 0.5], false)]);
  assert.equal(clean.auc, 1);
  assert.ok(Math.abs(clean.z - 2.236) < 0.01, `z ${clean.z}`);
  // Strong hands bet bigger on the flop and smaller on the turn: no overall tell.
  const mixed = S.rankTest([...items(1, [1, 1], true), ...items(1, [0.5, 0.5], false), ...items(2, [0.5, 0.5], true), ...items(2, [1, 1], false)]);
  assert.equal(mixed.auc, 0.5);
  assert.equal(mixed.z, 0);
  // River bets are bigger and stronger, but within each street size says nothing.
  const streets = S.rankTest([...items(1, [0.5, 0.5, 0.5], true), ...items(1, [0.5, 0.5, 0.5, 0.5], false), ...items(3, [1, 1, 1, 1, 1], true), ...items(3, [1], false)]);
  assert.equal(streets.auc, 0.5);
  assert.equal(streets.z, 0);
  assert.equal(S.rankTest(items(1, [1, 0.5], true)), null);
});

test("balanced river bluffs and the Wilson bound", () => {
  assert.equal(S.balancedBluffs(1), 1 / 3);
  assert.equal(S.balancedBluffs(0.5), 0.25);
  assert.ok(Math.abs(S.wilsonHigh(0, 10) - 0.213) < 0.001);
  assert.equal(S.wilsonHigh(0, 0), 1);
  // The chance of a bluff count this far off by luck: exact for a few bets, a normal curve for many.
  assert.deepEqual(S.tails([0.5, 0.5], 1), { low: 0.75, high: 0.75 });
  assert.deepEqual(S.tails([0.5, 0.5], 0), { low: 0.25, high: 1 });
  const many = S.tails(new Array(2000).fill(0.3), 600);
  assert.ok(Math.abs(many.low - 0.51) < 0.01 && Math.abs(many.high - 0.51) < 0.01, JSON.stringify(many));
});

test("a player who bets big with strong hands and small with weak ones", () => {
  const r = S.sizingReport([...bets(12, 0.9, "strong"), ...bets(3, 0.9, "medium"), ...bets(1, 0.33, "strong"), ...bets(5, 0.33, "medium"), ...bets(8, 0.33, "weak")]);
  const read = r.reads.find((x) => x.id === "bets");
  assert.equal(read.text, "Big bets are strong and small bets weak");
  assert.equal(read.level, "clear");
  assert.match(read.detail, /^Bets of 40% of the pot or more: 12 strong, 3 medium and 0 weak of 15 shown\. Smaller bets: 1 strong, 5 medium and 8 weak of 14 shown\.$/);
  assert.match(read.todo, /Fold more of your medium hands to their big bets\. Raise or float their small bets/);
  assert.deepEqual(r.all.rows.map((x) => [x.id, x.bets, x.n]), [["small", 14, 14], ["medium", 0, 0], ["large", 15, 15], ["over", 0, 0]]);
  // Your own bets: the same numbers are a leak, with advice to fix it.
  const own = S.sizingReport([...bets(12, 0.9, "strong"), ...bets(3, 0.9, "medium"), ...bets(1, 0.33, "strong"), ...bets(5, 0.33, "medium"), ...bets(8, 0.33, "weak")], { own: true });
  assert.match(own.reads[0].todo, /^A player who notices can fold to your big bets/);
  assert.match(own.reads[0].detail, /12 strong, 3 medium and 0 weak of 15\./);
});

test("the reverse: small bets strong, big bets weak", () => {
  const r = S.sizingReport([...bets(10, 0.3, "strong"), ...bets(4, 0.3, "medium"), ...bets(2, 1, "strong"), ...bets(6, 1, "medium"), ...bets(7, 1, "weak")]);
  const read = r.reads.find((x) => x.id === "bets");
  assert.equal(read.text, "Small bets are strong and big bets weak");
  assert.match(read.todo, /Give their small bets credit.*Call their big bets wider/);
});

test("no read when both sizes hold the same hands, or when big bets keep their bluffs", () => {
  const same = S.sizingReport([...bets(8, 0.33, "strong"), ...bets(8, 0.33, "medium"), ...bets(4, 0.33, "weak"), ...bets(8, 0.9, "strong"), ...bets(8, 0.9, "medium"), ...bets(4, 0.9, "weak")]);
  assert.equal(same.betTell.level, null);
  assert.deepEqual(same.reads, []);
  // Balanced: big bets are strong or bluffs, small bets mostly medium. Sizes go with strength, but
  // neither side is exploitable.
  const balanced = S.sizingReport([...bets(14, 0.9, "strong"), ...bets(8, 0.9, "weak"), ...bets(6, 0.33, "strong"), ...bets(14, 0.33, "medium"), ...bets(3, 0.33, "weak")]);
  assert.ok(balanced.betTell.test.z > 2);
  assert.equal(balanced.betTell.level, null);
  assert.deepEqual(balanced.reads, []);
});

test("river bluffs against the balanced share for the size", () => {
  const under = S.sizingReport([...bets(30, 1, "strong", 3)]);
  const read = under.reads.find((x) => x.id === "river");
  assert.equal(read.text, "River bets are rarely bluffs");
  assert.equal(read.level, "clear");
  assert.match(read.detail, /^0 of 30 heads-up river bets called and shown were bluffs \(no pair\); at those sizes a balanced player bluffs about 10 \(33%\)\.$/);
  const over = S.sizingReport([...bets(12, 0.5, "weak", 3), ...bets(8, 0.5, "strong", 3)]);
  assert.equal(over.river.side, "over");
  assert.equal(over.reads[0].text, "River bets are often bluffs");
  // Too few bets, or multiway pots: no read.
  assert.equal(S.sizingReport(bets(6, 1, "strong", 3)).river.level, null);
  assert.equal(S.sizingReport(bets(30, 1, "strong", 3, 3)).river, null);
  // The rows by size show the balanced share even where there are no bets.
  assert.deepEqual(under.river.rows.map((x) => [x.id, x.n, Math.round(x.balanced * 100)]), [["small", 0, 20], ["medium", 0, 26], ["large", 30, 33], ["over", 0, 38]]);
});

test("raise sizes: min-raises with strong hands, big raises as bluffs", () => {
  const r = S.sizingReport([...raises(10, 2, "strong"), ...raises(2, 2, "medium"), ...raises(5, 3.5, "weak")]);
  const read = r.reads.find((x) => x.id === "raises");
  assert.equal(read.text, "Small raises are strong and big raises weak");
  assert.match(read.detail, /^Raises of more than 2.5x the bet: 0 strong, 0 medium and 5 weak of 5 shown\. Smaller raises: 10 strong, 2 medium and 0 weak of 12 shown\.$/);
  assert.deepEqual(r.all.raises.map((x) => [x.id, x.n]), [["small", 12], ["big", 5]]);
});

test("open sizes: bigger with big pairs and AK, compared within each seat", () => {
  const open = (to, cls, pos = "CO") => ({ kind: "open", street: 0, to, pos, limpers: 0, allin: false, cls, premium: S.PREMIUM.has(cls) });
  const events = [...["AA", "KK", "AKo", "QQ", "AKs"].map((c) => open(4, c)), ...Array.from({ length: 20 }, (_, i) => open(2.5, ["T9s", "A5s", "KQo", "77"][i % 4])),
    ...Array.from({ length: 10 }, () => open(3, "K9s", "SB"))];
  const r = S.sizingReport(events);
  const read = r.reads.find((x) => x.id === "opens");
  assert.equal(read.text, "Opens bigger with big pairs and AK");
  assert.match(read.detail, /opened to 4bb on average \(5 shown\), 1.6 times the usual size from the seat/);
  assert.deepEqual(r.open.seats.map((s) => [s.pos, s.n, s.usual]), [["CO", 25, 2.5], ["SB", 10, 3]]);
  // Limped pots and straddles don't count.
  const limped = S.sizingReport(events.map((e) => ({ ...e, limpers: 1 })));
  assert.equal(limped.open.seats.length, 0);
});

test("collecting: players by site and name, unnamed live players in the pool only, your own bets apart", () => {
  const hands = [raised(10), river(11, "Qh Jh", "0.90")];
  hands[1].anon = ["Bob"];
  const data = S.collectSizing(hands);
  assert.equal(data.hands, 2);
  assert.deepEqual([...data.players.keys()], ["PokerStars|Bob"]);
  assert.equal(data.players.get("PokerStars|Bob").events.length, 2); // the raise and the turn bet; the anonymous river bet isn't his
  assert.equal(data.pool.length, 3);
  assert.equal(data.hero.length, 3); // two opens and a flop bet
});

test("an honest bettor across real hands is found, and comes first", () => {
  const hands = [];
  let id = 100;
  for (let i = 0; i < 9; i++) hands.push(river(id++, "7h 7c", "2.75")); // a set: a pot-sized bet
  for (let i = 0; i < 9; i++) hands.push(river(id++, "Qh Jh", "0.90")); // nothing: a third of the pot
  const data = S.collectSizing(hands);
  const tells = S.playersWithTells(data.players);
  assert.equal(tells.length, 1);
  assert.equal(tells[0].name, "Bob");
  assert.deepEqual(tells[0].reads.map((r) => [r.id, r.level, r.text]), [["bets", "clear", "Big bets are strong and small bets weak"]]);
});

test("players who size at random rarely get a read, and never a clear one", () => {
  const rng = seeded(11);
  const pick = (a) => a[Math.floor(rng() * a.length)];
  const group = () => (rng() < 0.4 ? "strong" : rng() < 0.67 ? "medium" : "weak");
  let clear = 0;
  let possible = 0;
  const N = 300;
  for (let k = 0; k < N; k++) {
    const events = [];
    const n = 20 + Math.floor(rng() * 150);
    for (let i = 0; i < n; i++) events.push({ kind: "bet", street: 1 + Math.floor(rng() * 2), frac: pick([0.33, 0.5, 0.66, 0.75, 1]), players: 2, allin: false, group: group() });
    for (let i = 0; i < n / 3; i++) {
      const frac = pick([0.5, 0.75, 1]);
      events.push({ kind: "bet", street: 3, frac, players: 2, allin: false, group: rng() < S.balancedBluffs(frac) ? "weak" : "strong" });
    }
    for (const r of S.sizingReport(events).reads) r.level === "clear" ? clear++ : possible++;
  }
  assert.equal(clear, 0);
  assert.ok(possible / N < 0.1, `${possible} possible reads in ${N} players`);
});
