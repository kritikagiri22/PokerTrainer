// Your imported hands, graded: shared by the Hands tab, the Drill ("Your hands") and the
// Progress tab. Hands come from handstore.js; each one is graded against a preflop chart when
// it's loaded, so picking another chart regrades every hand.

import * as store from "./handstore.js";
import * as H from "./hands.js";
import { parseHands } from "./hhparse.js";

const SETTINGS = "pokertrainer.hands.v1";
const ANALYSIS = { accuracy: 1.0, max_iters: 300 }; // % of the pot, iterations

let chartsPromise = null;
let rowsPromise = null;
let rowsChart = null;
const listeners = new Set();

/** The bundled preflop charts, loaded: [{id, name, description, pack}]. */
export function loadCharts() {
  chartsPromise ??= fetch("data/preflop/index.json")
    .then((r) => (r.ok ? r.json() : { packs: [] }))
    .then((index) => Promise.all((index.packs || []).map((p) => fetch(`data/preflop/${p.file}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((pack) => pack && { id: p.id, name: p.name, description: p.description, pack })
      .catch(() => null))))
    .then((list) => list.filter(Boolean))
    .catch(() => []);
  return chartsPromise;
}

/** "auto" (by stack depth and rake) or a chart id. */
export function chartSetting() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS) || "{}").chart || "auto";
  } catch {
    return "auto";
  }
}

export function setChartSetting(id) {
  try {
    localStorage.setItem(SETTINGS, JSON.stringify({ chart: id }));
  } catch {}
  changed();
}

/** Called after anything changes the hands: import, analysis, chart or clearing. */
export function onHandsChange(fn) {
  listeners.add(fn);
}

function changed() {
  rowsPromise = null;
  for (const fn of listeners) fn();
}

function gradeRow(hand, charts, setting, analysis) {
  const chart = (setting !== "auto" && charts.find((c) => c.id === setting)) || H.chooseChart(hand, charts);
  const pre = chart ? H.gradePreflop(hand, chart.pack) : { decisions: [], notes: [], reason: "No preflop charts found.", flop: null };
  // An analysis is only good for the chart its ranges came from.
  const post = analysis && chart && analysis.chart === chart.id ? analysis : null;
  return { hand, chart, pre, post, analysis, sum: H.handSummary(hand, pre, post) };
}

/** Every hand, newest first: {hand, chart, pre, post, analysis, sum}. */
export function loadRows() {
  const setting = chartSetting();
  if (!rowsPromise || rowsChart !== setting) {
    rowsChart = setting;
    rowsPromise = Promise.all([loadCharts(), store.loadHands(), store.loadAnalyses()]).then(([charts, hands, analyses]) => {
      const byKey = new Map(analyses.map((a) => [a.key, a]));
      return hands.sort((a, b) => b.t - a.t).map((h) => gradeRow(h, charts, setting, byKey.get(h.key)));
    });
  }
  return rowsPromise;
}

/**
 * Reads hand histories and saves the new hands: {read, added, skipped: [{id, reason}]}.
 */
export async function importText(text) {
  const { hands, skipped } = parseHands(text);
  const added = hands.length ? await store.addHands(hands) : 0;
  if (added) changed();
  return { read: hands.length, added, skipped };
}

export async function clearAll() {
  await store.clearHands();
  changed();
}

export const isPersistent = store.isPersistent;

// ---- Analysis on pt-server -----------------------------------------------------------------

async function api(path, body) {
  let res;
  try {
    res = await fetch(`api/${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Error("no-server");
  }
  let out;
  try {
    out = await res.json();
  } catch {
    throw new Error(res.status === 404 ? "no-server" : `HTTP ${res.status}`);
  }
  if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
  return out;
}

export const serverStatus = () => api("status");

/** Whether the solve on pt-server is this analysis's (so the Postflop solver can open it). */
export function isLoaded(status, analysis) {
  return !!(status?.solutions?.gto && status.spot?.id === analysis?.spot?.id && status.board === analysis?.board);
}

/**
 * Solves the flop of a hand on pt-server and grades the hero's decisions after the flop.
 * `onStatus(status)` gets the solve's progress. Throws "busy" while another solve is running.
 */
export async function analyzeHand(row, { onStatus, rake } = {}) {
  const setup = H.postflopSpot(row.hand, row.pre, row.chart.pack, { rake });
  if (setup.reason) throw new Error(setup.reason);
  const before = await api("status");
  if (before.state === "solving") throw new Error("busy");
  await api("solve", { spot: setup.spot, board: setup.board, ...ANALYSIS });
  let status;
  for (;;) {
    await new Promise((r) => setTimeout(r, 800));
    status = await api("status");
    onStatus?.(status);
    if (status.state !== "solving") break;
  }
  if (status.state === "failed") throw new Error(status.error || "The solve failed.");
  if (status.spot?.id !== setup.spot.id || !status.solutions?.gto) throw new Error("Another solve replaced this one before it finished.");
  const walk = await H.walkPostflop(row.hand, setup, (history) => api("node", { history, solution: "gto" }));
  const analysis = {
    key: row.hand.key, chart: row.chart.id, t: Date.now(), spot: setup.spot, board: setup.board, hero: setup.hero,
    players: setup.players, added: setup.added, decisions: walk.decisions, reason: walk.reason,
    exploitability: status.solutions.gto.exploitability_pct, iterations: status.solutions.gto.iterations,
  };
  await store.saveAnalysis(analysis);
  changed();
  return analysis;
}

// ---- Spots for the Drill ---------------------------------------------------------------------

/**
 * The decisions from your hands that the Drill deals: the ones you got wrong, preflop (a chart
 * decision) and after the flop (the solver's node, saved with the analysis).
 *   {id, kind: "pre", key, t, chart, history, combo, seat, cat, spot, loss, g}
 *   {id, kind: "post", key, t, index, node, line, combo, street, type, names, loss, g}
 */
export function drillPool(rows) {
  const out = [];
  for (const { hand, chart, pre, post } of rows) {
    if (!chart) continue;
    pre.decisions.forEach((d, i) => {
      if (!d.graded || d.ok) return;
      out.push({ id: `${hand.key}|pre|${i}`, kind: "pre", key: hand.key, t: hand.t, chart: chart.id, history: d.history, combo: hand.cards, seat: d.seat, cat: d.cat, spot: d.spot, loss: d.loss, g: d.g });
    });
    (post?.decisions || []).forEach((d, i) => {
      if (!d.graded || d.ok || !d.node) return;
      out.push({
        id: `${hand.key}|post|${i}`, kind: "post", key: hand.key, t: hand.t, index: i, node: d.node, line: d.line, combo: hand.cards,
        street: H.STREETS[d.street], type: d.type, names: { oop: post.spot.oop, ip: post.spot.ip }, loss: d.loss, g: d.g,
      });
    });
  }
  return out;
}
