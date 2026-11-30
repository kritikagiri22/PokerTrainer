// Loads the solution library from web/data/library/ (scripts/build_library.py) and turns each
// solved flop into a navigable tree. Flops are stored once per set of flops that are the same up
// to suits; any flop you ask for is read from its canonical form with the suits renamed back.
//
// The library also lives on the repo's library-data branch, which GitHub's runners grow
// (.github/workflows/library.yml). Both indexes are read and merged: for each spot, whichever
// copy has more solved flops is used, and its files are fetched from where that copy lives.
// Without a connection the local library works on its own.

import { handClass } from "./cards.js";
import { canonicalFlop, invertMap, renameSuits, orderCombo, nearestFlop } from "./flops.js";

const LIBRARY = "data/library";
export const HOSTED_LIBRARY = "https://raw.githubusercontent.com/poshakpathak/pokertrainer/library-data";
let indexPromise;
// Decoded flops kept in memory, the most recently used last. A decoded flop takes 1 to 2 MB, so
// keeping every one a long Drill or Play session dealt grew past what a phone can spare.
const SOLUTIONS_KEPT = 8;
const solutionCache = new Map();
const spotBase = new Map(); // spot id -> where its files are

const readIndex = (base) =>
  fetch(`${base}/index.json`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

/**
 * Two library indexes as one: every spot of either, each from the copy with more solved flops
 * (the local one on a tie). Each spot gets `base`, the folder or URL its files are read from.
 */
export function mergeIndexes(local, hosted, hostedBase = HOSTED_LIBRARY) {
  if (!hosted?.spots) return local;
  if (!local?.spots) {
    for (const spot of hosted.spots) spot.base = hostedBase;
    return hosted;
  }
  const byId = new Map(local.spots.map((s) => [s.id, s]));
  for (const spot of hosted.spots) {
    const mine = byId.get(spot.id);
    if (!mine || spot.flops.length > mine.flops.length) byId.set(spot.id, { ...spot, base: hostedBase });
  }
  return { ...local, spots: [...byId.values()] };
}

export function loadIndex() {
  indexPromise ??= Promise.all([readIndex(LIBRARY), readIndex(HOSTED_LIBRARY)])
    .then(([local, hosted]) => {
      const index = mergeIndexes(local, hosted);
      if (!index) throw new Error("data/library/index.json not found. Run scripts/build_library.py first.");
      return index;
    })
    .then((index) => {
      for (const spot of index.spots) {
        spot.base ??= LIBRARY;
        spotBase.set(spot.id, spot.base);
        spot.solved = new Set(spot.flops.map((f) => f.flop));
      }
      return index;
    });
  return indexPromise;
}

/** Where a spot's files are: the local library unless the hosted copy has more of it. */
async function baseOf(spotId) {
  if (!spotBase.has(spotId)) await loadIndex().catch(() => null);
  return spotBase.get(spotId) || LIBRARY;
}

/**
 * Where a flop is in a spot's library: its canonical form, whether that's solved, and if not
 * the closest solved flop. {flop, canon, map, solved, nearest} (nearest is canonical).
 */
export function findFlop(spot, flop) {
  const { canon, map } = canonicalFlop(flop);
  const solved = spot.solved?.has(canon) ?? spot.flops.some((f) => f.flop === canon);
  const nearest = solved ? canon : nearestFlop(canon, spot.flops.map((f) => f.flop));
  return { flop, canon, map, solved, nearest };
}

/** Whether a spot has `flop` (in any suits) solved. */
export function hasFlop(spot, flop) {
  try {
    return findFlop(spot, flop).solved;
  } catch {
    return false;
  }
}

/**
 * A solved flop, as a tree of decision nodes. `flop` can be in any suits: the canonical solve is
 * read and its suits renamed to match. Rejects if that flop isn't solved for the spot.
 *
 * The last few flops are kept in memory. `keep: false` reads a flop without keeping it (or
 * pushing the others out), for tabs that go through many flops at once.
 */
export function loadSolution(spotId, flop, { keep = true } = {}) {
  const key = `${spotId}/${flop}`;
  const have = solutionCache.get(key);
  if (have) {
    if (keep) {
      solutionCache.delete(key);
      solutionCache.set(key, have);
    }
    return have;
  }
  const { canon, map } = canonicalFlop(flop);
  const raw = loadPacked(spotId, canon).then((sol) => {
    const back = invertMap(map);
    const renamed = canon === flop ? sol : renameSolution(sol, back, flop);
    renamed.canon = { flop: canon, toCanon: map, fromCanon: back };
    return prepareSolution(renamed);
  });
  if (keep) {
    solutionCache.set(key, raw);
    raw.catch(() => solutionCache.delete(key));
    while (solutionCache.size > SOLUTIONS_KEPT) solutionCache.delete(solutionCache.keys().next().value);
  }
  return raw;
}

/** A spot's strategy summaries for every solved flop (the Reports tab). */
const reportCache = new Map();
export function loadReports(spotId) {
  if (!reportCache.has(spotId)) {
    reportCache.set(spotId, baseOf(spotId).then((base) => fetch(`${base}/${spotId}/reports.json`)).then((r) => {
      if (!r.ok) throw new Error(`No reports for ${spotId} yet.`);
      return r.json();
    }));
  }
  return reportCache.get(spotId);
}

async function loadPacked(spotId, canon) {
  const r = await fetch(`${await baseOf(spotId)}/${spotId}/${canon}.bin`);
  if (!r.ok) throw new Error(`Missing solution ${spotId}/${canon}`);
  const packed = await r.arrayBuffer();
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
  return decodeLibraryFile(new Uint8Array(await new Response(stream).arrayBuffer()));
}

// ---- The packed format (scripts/libformat.py) -------------------------------------------------

const CARD_RANKS = "23456789TJQKA";
const CARD_SUITS = "cdhs";
const cardName = (id) => CARD_RANKS[id >> 2] + CARD_SUITS[id & 3];
const ALL_COMBOS = (() => {
  const out = [];
  for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) out.push(cardName(b) + cardName(a));
  return out;
})();

/** Reads a decompressed library file into pt-solver's JSON shape, with reach multiplied out. */
export function decodeLibraryFile(bytes) {
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== "PTL1") throw new Error("Not a library file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hlen = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + hlen)));
  let pos = 8 + hlen;
  const bits = (n) => {
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = (bytes[pos + (i >> 3)] >> (i & 7)) & 1;
    pos += (n + 7) >> 3;
    return out;
  };
  const players = ["oop", "ip"];
  const hands = {};
  const weights = {};
  for (const p of players) {
    const mask = bits(ALL_COMBOS.length);
    hands[p] = ALL_COMBOS.filter((_, i) => mask[i]);
    const n = hands[p].length;
    weights[p] = new Float64Array(n);
    for (let i = 0; i < n; i++) weights[p][i] = view.getUint16(pos + 2 * i, true) / 65535;
    pos += 2 * n;
  }
  const scale = header.ev_scale;
  const reach = new Map([["", { oop: weights.oop, ip: weights.ip }]]);
  const nodes = [];
  for (const meta of header.nodes) {
    const p = meta.player;
    const k = meta.actions.length;
    const nAll = hands[p].length;
    const have = bits(nAll);
    const m = meta.n;
    // Every action but the last in 255ths; the last gets what's left of 255.
    const strat = [];
    const left = new Int32Array(m).fill(255);
    for (let a = 0; a < k - 1; a++) {
      const col = new Float64Array(m);
      for (let j = 0; j < m; j++) {
        col[j] = bytes[pos + j] / 255;
        left[j] -= bytes[pos + j];
      }
      pos += m;
      strat.push(col);
    }
    strat.push(Float64Array.from(left, (u) => Math.max(0, u) / 255));
    const ev = [];
    for (let a = 0; a < k; a++) {
      const col = new Float64Array(m);
      for (let j = 0; j < m; j++) col[j] = Math.round(view.getInt16(pos + 2 * j, true) * scale * 100) / 100;
      pos += 2 * m;
      ev.push(col);
    }
    const eq = new Float64Array(m);
    for (let j = 0; j < m; j++) eq[j] = bytes[pos + j] / 255;
    pos += m;

    const key = meta.path.join(" / ");
    const here = reach.get(key);
    const r = here[p];
    const rows = new Array(nAll).fill(null);
    const childReach = Array.from({ length: k }, () => new Float64Array(nAll));
    for (let i = 0, j = 0; i < nAll; i++) {
      if (!have[i]) continue;
      for (let a = 0; a < k; a++) childReach[a][i] = r[i] * strat[a][j];
      if (r[i] > 1e-4) {
        const row = [Math.round(r[i] * 1e4) / 1e4];
        for (let a = 0; a < k; a++) row.push(Math.round(strat[a][j] * 1e4) / 1e4);
        for (let a = 0; a < k; a++) row.push(ev[a][j]);
        row.push(Math.round(eq[j] * 1000) / 1000);
        rows[i] = row;
      }
      j++;
    }
    meta.actions.forEach((a, i) => reach.set(key ? `${key} / ${actionLabel(a)}` : actionLabel(a), { ...here, [p]: childReach[i] }));
    const { n, ...rest } = meta;
    nodes.push({ ...rest, hands: rows });
  }
  const { nodes: _n, hands: _h, ev_scale: _s, ...facts } = header;
  return { ...facts, hands, nodes, reach };
}

/** The same solution with every card's suit renamed (from the canonical flop to `flop`). */
function renameSolution(sol, map, flop) {
  const hands = {};
  for (const p of ["oop", "ip"]) hands[p] = sol.hands[p].map((c) => orderCombo(renameSuits(c, map)));
  const turns = (sol.turns || []).map((t) => ({ ...t, cards: t.cards.map((c) => ({ ...c, card: renameSuits(c.card, map) })) }));
  return { ...sol, flop, hands, canonHands: sol.hands, turns };
}

/** Must match `action_label` in solver/src/main.rs, which formats floats Rust-style. */
export function actionLabel(a) {
  const num = (n) => (Number.isInteger(n) ? `${n}.0` : `${n}`);
  switch (a.type) {
    case "fold": return "Fold";
    case "check": return "Check";
    case "call": return "Call";
    case "bet": return `Bet ${a.pct}%`;
    case "raise": return `Raise ${num(a.to_bb)}bb`;
    case "allin": return "All-in";
    default: return "?";
  }
}

/** Short human label with sizing, for buttons and legends. */
export function actionText(a) {
  switch (a.type) {
    case "fold": return "Fold";
    case "check": return "Check";
    case "call": return `Call ${a.add_bb}`;
    case "bet": return `Bet ${a.add_bb} (${a.pct}%)`;
    case "raise": return `Raise to ${a.to_bb}`;
    case "allin": return `All-in ${a.add_bb}`;
    default: return "?";
  }
}

/** Colors in the usual solver convention: passive green, fold blue, aggression red by size. */
export function actionColor(a, actions) {
  if (a.type === "fold") return "var(--act-fold)";
  if (a.type === "check" || a.type === "call") return "var(--act-passive)";
  if (a.type === "allin") return "var(--act-allin)";
  const aggressive = actions.filter((x) => x.type === "bet" || x.type === "raise");
  const i = aggressive.indexOf(a);
  const shades = ["var(--act-agg-1)", "var(--act-agg-2)", "var(--act-agg-3)"];
  return shades[Math.min(i, shades.length - 1)];
}

function prepareSolution(sol) {
  const byPath = new Map();
  for (const node of sol.nodes) {
    node.key = node.path.join(" / ");
    node.combos = sol.hands[node.player];
    node.labels = node.actions.map(actionLabel);
    byPath.set(node.key, node);
  }
  const turns = new Map((sol.turns || []).map((t) => [t.path.join(" / "), t]));
  for (const node of sol.nodes) {
    node.children = node.labels.map((label) => byPath.get([...node.path, label].join(" / ")) || null);
    // The turn report after each action that ends the flop with decisions left (null otherwise).
    node.turns = node.labels.map((label) => turns.get([...node.path, label].join(" / ")) || null);
  }
  sol.canonHands ??= sol.hands;
  sol.root = byPath.get("");
  sol.byPath = byPath;
  return sol;
}

/**
 * Per-hand view of a node: [{combo, cls, reach, strat[], ev[]}] for hands that reach it.
 */
export function nodeHands(node) {
  const n = node.actions.length;
  const out = [];
  node.hands.forEach((row, i) => {
    if (!row) return;
    const combo = node.combos[i];
    out.push({
      combo,
      cls: handClass(combo),
      reach: row[0],
      strat: row.slice(1, 1 + n),
      ev: row.slice(1 + n, 1 + 2 * n),
      // Equity was added to the export later; older files don't have it.
      eq: row.length > 1 + 2 * n ? row[1 + 2 * n] : null,
    });
  });
  return out;
}

/** Range-wide action frequencies at a node, weighted by how often each hand gets there. */
export function rangeFrequencies(hands, nActions) {
  const freq = new Array(nActions).fill(0);
  let total = 0;
  for (const h of hands) {
    total += h.reach;
    h.strat.forEach((s, a) => (freq[a] += s * h.reach));
  }
  return { freq: freq.map((f) => (total ? f / total : 0)), combos: total };
}

/** Groups a node's hands by class for the 13x13 grid. */
export function classSummary(hands, nActions) {
  const map = new Map();
  for (const h of hands) {
    let c = map.get(h.cls);
    if (!c) {
      c = { cls: h.cls, reach: 0, freq: new Array(nActions).fill(0), ev: new Array(nActions).fill(0), value: 0, eq: 0, hands: [] };
      map.set(h.cls, c);
    }
    c.reach += h.reach;
    c.hands.push(h);
    c.value += handValue(h) * h.reach;
    c.eq += (h.eq ?? 0) * h.reach;
    h.strat.forEach((s, a) => {
      c.freq[a] += s * h.reach;
      c.ev[a] += h.ev[a] * h.reach;
    });
  }
  for (const c of map.values()) {
    if (c.reach > 0) {
      c.freq = c.freq.map((f) => f / c.reach);
      c.ev = c.ev.map((e) => e / c.reach);
      c.value /= c.reach;
      c.eq /= c.reach;
    }
    c.hasEq = c.hands.every((h) => h.eq !== null);
  }
  return map;
}

/** EV of a hand playing the solver strategy at this node. */
export function handValue(h) {
  return h.strat.reduce((sum, s, a) => sum + s * h.ev[a], 0);
}
