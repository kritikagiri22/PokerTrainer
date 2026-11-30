// The stack depth guide (web/js/depthguide.js): one spot at every depth the library has, with
// the depths it doesn't have yet marked, compared on the flops solved at all of them.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as G from "../web/js/depthguide.js";

const read = (path) => JSON.parse(readFileSync(new URL(`../web/data/${path}`, import.meta.url)));
const local = read("library/index.json");
const base = local.spots.find((s) => s.id === "btn_vs_bb_srp");
const reports = read("library/btn_vs_bb_srp/reports.json").flops;

/** The local 100bb spot plus copies at other depths, the way the hosted library names them. */
function index() {
  const at = (depth, flops, extra = {}) => ({ ...base, id: `btn_vs_bb_srp_${depth}bb`, family: "btn_vs_bb_srp", depth_bb: depth, flops, ...extra });
  const some = base.flops.slice(0, 25);
  return {
    flops: local.flops,
    spots: [
      { ...base, family: "btn_vs_bb_srp", depth_bb: 100 },
      at(40, some, { stack_bb: 37.5, spr: 6.82, ranges: { oop: "AA,KK,QQ", ip: "AA,AKs:0.5" } }),
      at(200, []),
      at(60, base.flops.slice(0, 3)),
      { ...base, id: "btn_vs_bb_srp_rake", family: "btn_vs_bb_srp_rake", rake: { rate: 0.05, cap_bb: 3 } },
    ],
  };
}

test("every depth of a spot, with the ones not solved or not in the library", () => {
  const fams = G.families(index());
  assert.equal(fams.length, 1); // the raked copy isn't a depth
  const f = fams[0];
  assert.equal(f.name, "BTN vs BB, single-raised pot");
  assert.equal(f.aggressor, "BTN");
  assert.deepEqual(f.depths.map((d) => d.depth), G.DEPTHS);
  const by = Object.fromEntries(f.depths.map((d) => [d.depth, d]));
  assert.equal(by[40].flops, 25);
  assert.equal(by[200].flops, 0);
  assert.ok(by[200].spot);
  assert.equal(by[150].spot, null);
  assert.equal(f.solved, 3);
  // The first library's spots have no depth in their id: they're 100bb.
  assert.equal(G.depthOf({ id: "co_vs_bb_srp" }), 100);
  assert.equal(G.familyOf({ id: "co_vs_bb_srp_60bb" }), "co_vs_bb_srp");
});

test("range sizes in combos", () => {
  assert.equal(G.rangeCombos("AA,KK,QQ"), 18);
  assert.equal(G.rangeCombos("AA,AKs:0.5"), 8);
  assert.equal(G.rangeCombos("AKo,AhKd:0.05"), 12.1);
  assert.equal(G.rangeCombos(""), 0);
  const facts = G.spotFacts({ ...base, ranges: { oop: "AA", ip: "KK,QQ" }, spr: 6.8 });
  assert.deepEqual(facts.combos, { oop: 6, ip: 12 });
  assert.equal(facts.spr, 6.8);
});

test("depths are compared on the flops solved at all of them, leaving out the ones with too few", () => {
  const all = Object.keys(reports);
  const have = [
    { depth: 40, reports: Object.fromEntries(all.slice(0, 25).map((f) => [f, reports[f]])) },
    { depth: 60, reports: Object.fromEntries(all.slice(0, 3).map((f) => [f, reports[f]])) },
    { depth: 100, reports },
  ];
  const set = G.compareSet(have);
  assert.deepEqual(set.used, [40, 100]);
  assert.deepEqual(set.skipped, [60]);
  assert.equal(set.flops.length, 25);
  // One depth alone is compared on its own flops.
  assert.equal(G.compareSet([{ depth: 100, reports }]).flops.length, all.length);
  assert.deepEqual(G.compareSet([]).used, []);
});

test("the c-bet and the answer to it at one depth, and what changes between depths", () => {
  const flops = Object.keys(reports).slice(0, 25);
  const s = G.depthStats(base, reports, flops, local.flops);
  assert.ok(s.cbet > 0.2 && s.cbet < 0.95, `c-bet ${s.cbet}`);
  assert.ok(Math.abs(s.fold + s.call + s.raise - 1) < 1e-6);
  assert.ok(Math.abs(s.sizes.reduce((t, x) => t + x.share, 0) - 1) < 1e-6);
  assert.ok(s.equity > 0.3 && s.equity < 0.6);
  assert.ok(s.textures.groups.length > 1);
  // A shallower copy that c-bets everything at the small size.
  const shallow = {};
  for (const f of flops) {
    const nodes = JSON.parse(JSON.stringify(reports[f].nodes));
    const c = nodes.Check;
    c.freq = c.actions.map((a, i) => (i === 1 ? 1 : 0));
    shallow[f] = { ...reports[f], nodes };
  }
  const lo = G.depthStats(base, shallow, flops, local.flops);
  assert.ok(Math.abs(lo.cbet - 1) < 1e-9);
  const fam = G.families(index())[0];
  const rows = [
    { depth: 40, facts: G.spotFacts({ ...base, spr: 6.8, ranges: { oop: "AA", ip: base.ranges.ip } }), stats: lo },
    { depth: 100, facts: G.spotFacts(base), stats: s },
  ];
  const notes = G.takeaways(fam, rows);
  assert.match(notes[0], /^The BTN c-bets more at 40bb: 100% of the time against \d+% at 100bb\.$/);
  assert.ok(notes.some((n) => /The BB gets here with fewer hands at 40bb: 6 combos/.test(n)));
  assert.deepEqual(G.takeaways(fam, rows.slice(1)), []);
});

test("preflop charts side by side by depth, without the straddle and ante ones", () => {
  const charts = read("preflop/index.json").packs.map((p) => ({ id: p.id, name: p.name, pack: read(`preflop/${p.file}`) }));
  const list = G.preflopByDepth(charts);
  assert.ok(!list.some((c) => /straddle|ante/.test(c.id)));
  assert.deepEqual(list.map((c) => c.depth), [...list.map((c) => c.depth)].sort((a, b) => a - b));
  const btn = list[0].checks.find((x) => x.id === "btn_open");
  assert.ok(btn.raise > 0.2 && btn.raise < 0.8);
});
