// Hands tab: import your hand histories and see where you lose EV against the solver. Every
// preflop decision is graded against a Preflop solver chart as soon as the hands are read;
// hands that see a flop heads-up can be solved on pt-server, which grades the decisions after
// the flop too. Your mistakes go to the Drill's "Your hands" source.

import * as H from "./hands.js";
import * as D from "./handdata.js";
import * as P from "./progress.js";
import * as pf from "./pfpack.js";
import { stakesText, moneyText } from "./hhparse.js";
import { rakeText, measureRake } from "./rake.js";
import { cardsHtml, handClass } from "./cards.js";
import * as C from "./coach.js";
import * as CV from "./coachview.js";
import { DEPTHS, nearestDepth, setDepthMix, ASSUMED_DEPTH_MIX, loadIndex, lookupSpot, hasFlop } from "./data.js";

const PREFS = "pokertrainer.handsview.v1";
const RANGES = [["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["all", "All time"]];
const SORTS = [["loss", "Most EV lost"], ["new", "Newest"], ["pot", "Biggest pots"], ["net", "Biggest losses"]];
const SHOWS = [["all", "All hands"], ["mistakes", "With mistakes"], ["flop", "Saw a flop heads-up"], ["ungraded", "Not graded"]];
const PAGE = 50;
const GRADE_CLS = ["good", "ok", "bad", "bad"];

const state = {
  root: null,
  hooks: {},
  rows: [],
  charts: [],
  range: "all",
  seat: "any",
  sort: "loss",
  show: "all",
  shown: PAGE,
  open: null, // the hand shown in detail
  server: null, // pt-server's status, or null without a server
  queue: [], // hand keys waiting to be analyzed
  exact: new Set(), // hand keys to solve with their own bet sizes
  wakeLock: null, // keeps the screen on while a long queue runs
  running: null, // {key, status, n, of}
  stop: false,
  message: "", // the last import's result
  notice: "", // shown once at the top after an import
  importing: false,
  persistent: true,
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const num = (x) => String(Math.round(x * 100) / 100);
const bb = (x) => `${num(x)}bb`;
const pct = (x) => `${Math.round(x * 100)}%`;
const signed = (x, d = 1) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(d)}`;
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const dateText = (t) => (t ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "No date");
const timeText = (t) => (t ? new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "");

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) || "{}");
    if (RANGES.some(([id]) => id === p.range)) state.range = p.range;
    if (SORTS.some(([id]) => id === p.sort)) state.sort = p.sort;
    if (SHOWS.some(([id]) => id === p.show)) state.show = p.show;
    if (p.seat === "any" || pf.SEATS.includes(p.seat)) state.seat = p.seat;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ range: state.range, sort: state.sort, show: state.show, seat: state.seat }));
  } catch {}
}

/** hooks: {onDrill(spec), onOpenPreflop({pack, history, cls}), onOpenSolver({path, solution, cls}), onOpenStudy(spotId, flop, path)} */
export async function initHands(root, hooks = {}) {
  state.root = root;
  state.hooks = hooks;
  loadPrefs();
  root.innerHTML = `<div class="handsview"><div id="hd-body"><p class="hint">Loading your hands…</p></div></div>`;
  D.onHandsChange(() => {
    if (root.isConnected && !root.hidden && !state.importing && !state.running) refreshHands();
  });
  state.persistent = await D.isPersistent();
  state.index = await loadIndex().catch(() => null);
  await refreshHands();
}

/** Loads the hands again (an import or analysis elsewhere may have changed them) and redraws. */
export async function refreshHands() {
  if (!state.root) return;
  const [rows, charts, server] = await Promise.all([D.loadRows(), D.loadCharts(), D.serverStatus().catch(() => null)]);
  state.rows = rows;
  state.charts = charts;
  state.server = server;
  render();
}

/** Shows one hand (from the Drill). */
export async function openHand(key) {
  state.open = key;
  if (state.root) await refreshHands();
}

// ---- Filtering ---------------------------------------------------------------------------------

/** The spot to solve after the flop, or {reason}: worked out once per hand. */
function setupOf(row) {
  row.setup ??= H.postflopSpot(row.hand, row.pre, row.chart?.pack || { config: {} }, { rake: D.handRake(row) });
  return row.setup;
}

function windowBounds() {
  const earliest = state.rows.reduce((m, r) => (r.hand.t && r.hand.t < m ? r.hand.t : m), Date.now());
  return P.rangeBounds(state.range, Date.now(), earliest);
}

function filtered() {
  const { from, to } = windowBounds();
  return state.rows.filter((r) => (state.range === "all" || (r.hand.t >= from && r.hand.t < to))
    && (state.seat === "any" || r.sum.pos === state.seat));
}

function listed(rows) {
  let out = rows;
  if (state.show === "mistakes") out = out.filter((r) => r.sum.mistakes > 0);
  else if (state.show === "flop") out = out.filter((r) => !setupOf(r).reason);
  else if (state.show === "ungraded") out = out.filter((r) => !r.sum.decisions && r.pre.reason);
  const by = {
    loss: (a, b) => b.sum.loss - a.sum.loss || b.hand.t - a.hand.t,
    new: (a, b) => b.hand.t - a.hand.t,
    pot: (a, b) => b.hand.pot - a.hand.pot || b.hand.t - a.hand.t,
    net: (a, b) => a.hand.net - b.hand.net || b.hand.t - a.hand.t,
  }[state.sort];
  return out.slice().sort(by);
}

/** Groups why hands couldn't be graded, in a few words each. */
function reasonGroup(text) {
  if (/Heads-up/.test(text)) return "Heads-up hands";
  if (/straddle/i.test(text)) return "Straddles";
  if (/extra blind|blinds weren't/i.test(text)) return "Extra or missing blinds";
  if (/Antes/.test(text)) return "Antes";
  if (/full-ring|charts don't have|starts at/.test(text)) return "Full-ring early seats";
  if (/too rare/.test(text)) return "Lines too rare for the chart";
  if (/never does here|went on after/.test(text)) return "Lines the chart doesn't have (limps, cold calls of a 3-bet)";
  if (/order of play/.test(text)) return "Order of play didn't match";
  if (/all-in/.test(text)) return "Short all-ins";
  return "Other";
}

// ---- Page --------------------------------------------------------------------------------------

function render() {
  const body = state.root.querySelector("#hd-body");
  if (!state.rows.length) {
    body.innerHTML = `<div class="hd-start">${importPanel(true)}</div>`;
    wireImport(body);
    return;
  }
  const rows = filtered();
  const notice = state.notice;
  state.notice = "";
  body.innerHTML = `
    ${notice ? `<p class="hd-notice">${esc(notice)}</p>` : ""}
    <div class="pg-filters" id="hd-filters">${filtersHtml()}</div>
    <div class="pg-kpis">${kpisHtml(rows)}</div>
    <div class="hd-grid">
      <div class="hd-main">
        <section class="panel" id="hd-leaks">${leaksHtml(rows)}</section>
        <section class="panel" id="hd-list">${listHtml(rows)}</section>
      </div>
      <div class="hd-side">
        <section class="panel" id="hd-detail">${detailHtml()}</section>
        <section class="panel" id="hd-analyze">${analyzeHtml(rows)}</section>
        ${rakeHtml(rows)}
        ${stacksHtml(state.rows)}
        ${importPanel(false)}
        ${ungradedHtml(rows)}
      </div>
    </div>`;
  wireFilters(body);
  wireImport(body);
  wireLeaks(body);
  wireList(body);
  wireDetail(body);
  wireAnalyze(body);
}

function filtersHtml() {
  const charts = state.charts;
  const setting = D.chartSetting();
  return `
    <div class="tabs" id="hd-range">${RANGES.map(([id, name]) => `<button data-range="${id}" class="${id === state.range ? "active" : ""}">${name}</button>`).join("")}</div>
    <label class="pg-src">Your seat <select id="hd-seat"><option value="any">Any</option>${pf.SEATS.map((s) => `<option ${s === state.seat ? "selected" : ""}>${s}</option>`).join("")}</select></label>
    <label class="pg-src">Chart <select id="hd-chart">
      <option value="auto">Closest stack depth</option>
      ${charts.map((c) => `<option value="${esc(c.id)}" ${c.id === setting ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
    </select></label>`;
}

function wireFilters(body) {
  body.querySelector("#hd-range").onclick = (e) => {
    const r = e.target.closest("button")?.dataset.range;
    if (!r) return;
    state.range = r;
    state.shown = PAGE;
    savePrefs();
    render();
  };
  body.querySelector("#hd-seat").onchange = (e) => {
    state.seat = e.target.value;
    state.shown = PAGE;
    savePrefs();
    render();
  };
  const chart = body.querySelector("#hd-chart");
  chart.value = D.chartSetting();
  chart.onchange = () => D.setChartSetting(chart.value);
}

function kpisHtml(rows) {
  const n = rows.length;
  const decisions = rows.flatMap((r) => r.pre.decisions.filter((d) => d.graded));
  const pre = decisions.reduce((s, d) => s + d.loss, 0);
  const ok = decisions.filter((d) => d.ok).length;
  const analyzed = rows.filter((r) => r.post);
  const postDec = analyzed.flatMap((r) => r.post.decisions.filter((d) => d.graded));
  const post = postDec.reduce((s, d) => s + d.loss, 0);
  const net = rows.reduce((s, r) => s + r.hand.net, 0);
  const span = rows.length ? `${dateText(rows.at(-1).hand.t)} to ${dateText(rows[0].hand.t)}` : "";
  const tile = (label, value, note) => `<div class="pg-tile"><span>${label}</span><b>${value}</b><small>${note}</small></div>`;
  // Rates per 100 hands once there are enough hands for them to mean something; totals before.
  const per100 = n >= 100;
  return [
    tile("Hands", n.toLocaleString(), span || "None in this window"),
    tile("Preflop EV lost", n ? `${(per100 ? (pre / n) * 100 : pre).toFixed(per100 ? 1 : 2)}bb` : "–",
      n ? `${per100 ? "per 100 hands" : `in ${plural(n, "hand")}`}, ${plural(decisions.length, "decision")} graded` : ""),
    tile("Preflop accuracy", decisions.length ? pct(ok / decisions.length) : "–", "decisions the chart agrees with"),
    tile("After the flop", analyzed.length ? `${(post / analyzed.length).toFixed(2)}bb` : "–",
      analyzed.length ? `EV lost per analyzed hand, ${plural(analyzed.length, "hand")}` : "Analyze hands that saw a flop"),
    tile("Result", n ? `${signed(per100 ? (net / n) * 100 : net)}bb` : "–", `${per100 ? "won per 100 hands" : "won in total"}, luck included`),
  ].join("");
}

function leaksHtml(rows) {
  const entries = H.decisionEntries(rows);
  const table = P.leakTable(entries).filter((r) => r.n > 0);
  if (!table.length) return `<h3>Where you lose the most</h3><p class="hint">No graded decisions in this window.</p>`;
  const top = table.slice(0, 10);
  const most = Math.max(1e-9, ...top.map((r) => r.loss));
  return `<h3>Where you lose the most <small>${plural(entries.length, "graded decision")}</small></h3>
    <div class="scroll"><table class="combos pg-leaktable">
      <thead><tr><th>Situation</th><th>Decisions</th><th>Correct</th><th>EV lost</th><th>Each</th><th></th></tr></thead>
      <tbody>${top.map((r) => `<tr>
        <td>${esc(r.label)}<div class="pg-share" style="margin-left:0"><span style="width:${(r.loss / most) * 100}%"></span></div>
          <small class="meta">${esc(r.spots.slice(0, 2).map((s) => s.label).join(", "))}</small></td>
        <td>${r.n}</td><td>${pct(r.ok / r.n)}</td><td>${r.loss.toFixed(1)}bb</td><td>${(r.loss / r.n).toFixed(2)}bb</td>
        <td>${r.ok < r.n && state.hooks.onDrill ? `<button class="secondary pg-drill" data-leak="${esc(r.id)}">Drill</button>` : ""}</td></tr>`).join("")}</tbody>
    </table></div>
    <p class="hint">Drill deals the spots from your hands you got wrong, with your hand and others like it.</p>`;
}

function wireLeaks(body) {
  body.querySelector("#hd-leaks").onclick = (e) => {
    const id = e.target.closest("[data-leak]")?.dataset.leak;
    if (id) state.hooks.onDrill?.({ hands: { leak: id } });
  };
}

/** "BTN raises to 3, BB calls": the preflop line without the folds. */
function preflopLine(hand, pos) {
  let level = 0;
  const parts = [];
  for (const a of hand.actions) {
    if (a.street !== 0) break;
    if (a.kind === "fold") continue;
    const who = a.name === hand.hero ? "you" : pos.byName[a.name]?.pos || "?";
    const verb = a.kind === "raise" ? `${level === 0 ? "open" : `${level + 2}-bet`} ${num(a.to)}` : a.kind === "call" ? (level === 0 ? "limp" : "call") : a.kind;
    parts.push(`${who} ${verb}`);
    if (a.kind === "raise") level++;
  }
  return parts.length ? cap(parts.join(", ")) : "Folded to the BB";
}

function gradeChip(g) {
  if (g < 0) return `<span class="meta">–</span>`;
  return `<span class="hd-chip ${GRADE_CLS[g]}">${P.GRADES[g]}</span>`;
}

function listHtml(rows) {
  const list = listed(rows);
  const page = list.slice(0, state.shown);
  return `<div class="hd-listhead">
      <h3>Your hands <small>${list.length === rows.length ? plural(rows.length, "hand") : `${list.length} of ${rows.length}`}</small></h3>
      <label class="pg-src">Show <select id="hd-show">${SHOWS.map(([id, name]) => `<option value="${id}" ${id === state.show ? "selected" : ""}>${name}</option>`).join("")}</select></label>
      <label class="pg-src">Sort <select id="hd-sort">${SORTS.map(([id, name]) => `<option value="${id}" ${id === state.sort ? "selected" : ""}>${name}</option>`).join("")}</select></label>
    </div>
    ${page.length ? `<div class="scroll"><table class="combos hd-hands">
      <thead><tr><th>Date</th><th>Seat</th><th>Hand</th><th>Line</th><th>Result</th><th>EV lost</th><th>Grade</th></tr></thead>
      <tbody>${page.map((r) => {
        const pos = H.positions(r.hand);
        const board = r.hand.board.length >= 3 ? ` <span class="hd-board">${cardsHtml(r.hand.board.join(""), "tiny")}</span>` : "";
        const lost = r.sum.decisions ? r.sum.loss.toFixed(2) : "–";
        return `<tr data-key="${esc(r.hand.key)}" class="${r.hand.key === state.open ? "chosen" : ""}" tabindex="0">
          <td>${dateText(r.hand.t)}<small>${timeText(r.hand.t)}</small></td>
          <td>${esc(r.sum.pos)}</td>
          <td>${cardsHtml(r.hand.cards, "tiny")}</td>
          <td>${esc(preflopLine(r.hand, pos))}${board}${r.post ? ` <span class="hd-tag">analyzed</span>` : ""}</td>
          <td class="${r.hand.net > 0 ? "up" : r.hand.net < 0 ? "down" : ""}">${signed(r.hand.net)}</td>
          <td>${lost}</td>
          <td>${r.sum.decisions ? gradeChip(r.sum.worst) : `<span class="meta" title="${esc(r.pre.reason || "")}">not graded</span>`}</td></tr>`;
      }).join("")}</tbody></table></div>
      ${list.length > page.length ? `<button class="link" id="hd-more">Show ${Math.min(PAGE, list.length - page.length)} more</button>` : ""}`
      : `<p class="hint">No hands match.</p>`}`;
}

function wireList(body) {
  const el = body.querySelector("#hd-list");
  el.querySelector("#hd-show").onchange = (e) => {
    state.show = e.target.value;
    state.shown = PAGE;
    savePrefs();
    render();
  };
  el.querySelector("#hd-sort").onchange = (e) => {
    state.sort = e.target.value;
    state.shown = PAGE;
    savePrefs();
    render();
  };
  el.querySelector("#hd-more")?.addEventListener("click", () => {
    state.shown += PAGE;
    render();
  });
  const pickRow = (tr) => {
    state.open = tr.dataset.key;
    render();
    const d = state.root.querySelector("#hd-detail");
    if (d && window.innerWidth < 1100) d.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  el.querySelector("tbody")?.addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-key]");
    if (tr) pickRow(tr);
  });
  el.querySelector("tbody")?.addEventListener("keydown", (e) => {
    const tr = e.target.closest("tr[data-key]");
    if (tr && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      pickRow(tr);
    }
  });
}

// ---- One hand ------------------------------------------------------------------------------------

function openRow() {
  return state.rows.find((r) => r.hand.key === state.open) || null;
}

// ---- The review coach ----------------------------------------------------------------------------

const coachCache = new Map(); // explanations by hand, chart, analysis and decision

/**
 * The coach's explanation of one of the hero's decisions: {expl, partial}, or null. Preflop it's
 * worked out from the chart; after the flop from the facts saved with the analysis, or for an
 * analysis made before the coach, from the solver's node alone (`partial`).
 */
function explanation(row, which, idx, d) {
  const id = `${row.hand.key}|${row.chart?.id}|${row.post?.t || 0}|${which}|${idx}`;
  if (!coachCache.has(id)) {
    let out = null;
    try {
      if (which === "pre") {
        const facts = row.chart?.pack && C.preflopFacts({ pack: row.chart.pack, history: d.history, combo: row.hand.cards, chosen: d.chosen });
        if (facts) out = { expl: CV.explain(facts), partial: false };
      } else if (d.coach) {
        out = { expl: CV.explain(d.coach, { board: false }), partial: false };
      } else if (d.node) {
        const names = { oop: row.post.spot.oop, ip: row.post.spot.ip };
        const facts = C.postflopFacts({ node: d.node, combo: row.hand.cards, names, chosen: d.chosen, facing: d.type === "bet" || d.type === "raise" ? d.type : null });
        out = { expl: CV.explain(facts, { board: false }), partial: true };
      }
    } catch {
      out = null;
    }
    coachCache.set(id, out);
  }
  return coachCache.get(id);
}

function coachBlock(row, which, idx, d) {
  const e = explanation(row, which, idx, d);
  if (!e?.expl) return "";
  return `<details class="coach" open><summary>Coach: why the solver plays it this way</summary>
    ${CV.explanationHtml(e.expl)}
    ${e.partial ? `<p class="hint">Solve this hand again for the whole review: how ${esc(row.post.spot[d.node.player === "oop" ? "ip" : "oop"])}'s range compares with yours, how they answer each bet, and what your cards block.</p>` : ""}
  </details>`;
}

/** The hand in a few lines: how many decisions match the solver, and the costliest mistake with the coach's reason. */
function coachTakeHtml(row) {
  const all = [...row.pre.decisions.map((d, i) => ["pre", i, d]), ...(row.post?.decisions || []).map((d, i) => ["post", i, d])];
  const graded = all.filter(([, , d]) => d.graded);
  if (!graded.length) return "";
  const total = graded.reduce((t, [, , d]) => t + d.loss, 0);
  const bad = graded.filter(([, , d]) => !d.ok);
  const later = !row.post && !setupOf(row).reason ? " Analyze the flop, turn and river below for the rest of the hand." : "";
  if (!bad.length) {
    const n = graded.length;
    return `<div class="coach coach-take"><h4>Coach's take</h4>
      <p>${n === 1 ? "Your graded decision is" : `All ${n} graded decisions are`} the solver's play${total >= 0.005 ? `, ${bb(total)} away from its best EV in all` : ""}.${later}</p></div>`;
  }
  const [which, idx, worst] = bad.reduce((x, y) => (y[2].loss > x[2].loss ? y : x));
  const e = explanation(row, which, idx, worst);
  const why = e?.expl.items.find((it) => it.key === "why");
  const where = which === "pre" ? "preflop" : `on the ${H.STREETS[worst.street]}`;
  return `<div class="coach coach-take"><h4>Coach's take</h4>
    <p>${plural(bad.length, "mistake")} in ${plural(graded.length, "graded decision")}, ${bb(total)} of EV lost in all.
      ${bad.length > 1 ? `The costliest is ${where}, ${bb(worst.loss)}.` : `It's ${where}.`}${later}</p>
    ${e ? `<p class="coach-head">${CV.coachText(e.expl.headline)}</p>${why ? `<p>${CV.coachText(why.text)}</p>` : ""}` : ""}
  </div>`;
}

function decisionHtml(d, which, idx, row) {
  if (!d.graded) return `<div class="hd-dec na"><p class="hint">Not graded: ${esc(d.why)}</p></div>`;
  const evText = (x) => (which === "pre" ? `${x >= 0 ? "+" : ""}${x.toFixed(2)}` : x.toFixed(2));
  const rows = d.labels.map((label, i) => `<tr class="${i === d.chosen ? "chosen" : ""}">
    <td>${esc(label)}</td><td><div class="mini"><span style="width:${d.freq[i] * 100}%;background:var(--accent)"></span></div>${pct(d.freq[i])}</td>
    <td class="${i === d.best ? "best" : ""}">${evText(d.ev[i])}</td><td>${(d.ev[d.best] - d.ev[i]).toFixed(2)}</td></tr>`).join("");
  const lost = `EV lost ${d.loss.toFixed(2)}bb${d.loss >= 0.005 ? ` (${d.lp.toFixed(1)}% of the pot)` : ""}`;
  const why = d.ok
    ? d.loss < 0.005 ? "The best play." : `The solver plays this ${pct(d.freq[d.chosen])} of the time.`
    : `${lost}. The best play is ${esc(d.labels[d.best])}.`;
  const links = [];
  if (state.hooks.onDrill) links.push(`<button class="link" data-drill="${which}|${idx}">Drill this spot</button>`);
  if (which === "pre" && state.hooks.onOpenPreflop) links.push(`<button class="link" data-openpf="${idx}">Open in the Preflop solver</button>`);
  if (which === "post" && state.hooks.onOpenSolver && D.isLoaded(state.server, openRow()?.post)) links.push(`<button class="link" data-opensv="${idx}">Open in the Postflop solver</button>`);
  // Mistakes are open; the solver's play at a correct decision is a click away.
  return `<details class="hd-dec ${d.ok ? "" : GRADE_CLS[d.g]}" ${d.ok ? "" : "open"}>
    <summary>${d.ok ? `The solver's play <small>${why}</small>` : why}</summary>
    <table class="combos result"><thead><tr><th>Action</th><th>Solver</th><th>EV</th><th>Loss</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="hint">${which === "pre" ? "EV in bb, compared with folding." : "EV is what the hand expects to win from here, in bb."}</p>
    ${coachBlock(row, which, idx, d)}
    ${links.length ? `<div class="hd-links">${links.join("")}</div>` : ""}
  </details>`;
}

function handLogHtml(row) {
  const { hand, pre, post } = row;
  const pos = H.positions(hand);
  const posOf = (n) => pos.byName[n]?.pos || "?";
  const who = (n) => (n === hand.hero ? `<b>You</b> <small>${esc(posOf(n))}</small>` : esc(posOf(n)));
  const at = new Map();
  pre.decisions.forEach((d, i) => at.set(d.i, ["pre", i, d]));
  (post?.decisions || []).forEach((d, i) => at.set(d.i, ["post", i, d]));
  const canAnalyze = !post && !setupOf(row).reason;
  const reads = new Map((post?.reads || []).map((r) => [r.i, r]));
  let html = "";
  let level = 0;
  for (let s = 0; s < 4; s++) {
    const acts = hand.actions.map((a, i) => [a, i]).filter(([a]) => a.street === s);
    if (s > 0 && hand.board.length < s + 2) break;
    const start = H.streetStart(hand, s);
    const board = s === 0 ? "" : cardsHtml(hand.board.slice(s === 1 ? 0 : s + 1, s + 2).join(""), "tiny");
    const blinds = s === 0 ? hand.posts.map((p) => `${who(p.name)} posts ${p.kind === "sb" ? "the small blind" : p.kind === "bb" ? "the big blind" : p.kind === "straddle" ? "a straddle" : p.kind === "ante" ? "an ante" : "a blind"} ${bb(p.amount)}`).join(" · ") : "";
    html += `<div class="hd-street"><h4>${cap(H.STREETS[s])} ${board}${s > 0 ? ` <small>pot ${bb(start.pot)}</small>` : ""}</h4>`;
    if (blinds) html += `<p class="meta">${blinds}</p>`;
    if (s > 0) html += `<p class="coach-street">${CV.coachText(C.boardText(hand.board.slice(0, s + 2).join(""), post?.changes?.[s] || null))}</p>`;
    html += `<ol class="hd-acts">`;
    let folds = [];
    const flush = () => {
      if (folds.length) html += `<li class="meta">${folds.map((n) => esc(posOf(n))).join(", ")} fold${folds.length === 1 ? "s" : ""}</li>`;
      folds = [];
    };
    for (const [a, i] of acts) {
      if (a.kind === "fold" && a.name !== hand.hero && !at.has(i)) {
        folds.push(a.name);
        continue;
      }
      flush();
      const dec = at.get(i);
      const mine = a.name === hand.hero;
      const words = H.actionWords(a, level, mine);
      const tag = dec ? (dec[2].graded ? `<span class="hd-chip ${GRADE_CLS[dec[2].g]}">${P.GRADES[dec[2].g]}</span>` : `<span class="meta">not graded</span>`)
        : mine && s > 0 ? `<span class="meta">${canAnalyze ? "not analyzed yet" : row.post ? "not graded" : ""}</span>` : "";
      const read = !mine && reads.get(i);
      const readHtml = read ? `<p class="coach-read">${CV.coachText(C.actionRangeText(posOf(a.name), read.action, read))}</p>` : "";
      html += `<li class="${mine ? "me" : ""}"><span>${who(a.name)} ${esc(words)}</span>${tag}${readHtml}${dec ? decisionHtml(dec[2], dec[0], dec[1], row) : ""}</li>`;
      if (s === 0 && a.kind === "raise") level++;
    }
    flush();
    html += `</ol></div>`;
  }
  const won = Object.entries(hand.won).map(([n, x]) => `${who(n)} ${n === hand.hero ? "win" : "wins"} ${bb(x)}`);
  const shown = Object.entries(hand.shown).filter(([n]) => n !== hand.hero).map(([n, c]) => `${esc(posOf(n))} shows ${cardsHtml(c, "tiny")}`);
  html += `<p class="hd-end">${[...shown, ...won].join(" · ") || ""}</p>`;
  return html;
}

function detailHtml() {
  const row = openRow();
  if (!row) return `<h3>Hand</h3><p class="hint">Pick a hand in the list to replay it with the solver's play at each of your decisions.</p>`;
  const { hand, pre, chart } = row;
  const pos = H.positions(hand);
  const notes = [...pre.notes];
  if (pre.reason) notes.push(`${pre.decisions.length ? "Graded up to here: " : "Not graded: "}${pre.reason}`);
  const post = row.post;
  if (post?.reason) notes.push(`After the flop: ${post.reason}`);
  if (post?.added) notes.push("The chart (almost) never plays your hand this way, so it was added to your range at a low weight to solve the flop.");
  if (row.analysis && !post) notes.push("This hand was analyzed with another chart. Analyze it again to grade it with this one.");
  return `
    <div class="hd-dethead">
      <h3>${esc(pos.byName[hand.hero]?.pos || "?")} <small>${esc(stakesText(hand))} · ${esc(hand.site)}</small></h3>
      <span class="${hand.net > 0 ? "up" : hand.net < 0 ? "down" : ""}"><b>${signed(hand.net)}bb</b> <small>${esc(moneyText(hand, hand.net))}</small></span>
    </div>
    <p class="meta">${dateText(hand.t)} ${timeText(hand.t)} · table ${esc(hand.table || "?")} · hand #${esc(hand.id)} · ${chart ? `graded with ${esc(chart.name)}` : "no chart"}</p>
    <div class="hd-hole">${cardsHtml(hand.cards, "big")}</div>
    ${notes.length ? `<ul class="cautions">${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
    ${coachTakeHtml(row)}
    ${handLogHtml(row)}
    ${libraryHtml(row)}
    ${analysisBox(row)}
    <details class="hd-raw"><summary>Hand history</summary><pre>${esc(hand.raw)}</pre></details>`;
}

/** Where the presolved library has this hand's pot: the closest solved depth, and whether its flop is solved. */
function libraryHtml(row) {
  const setup = setupOf(row);
  if (setup.reason || !setup.family || !state.index || !state.hooks.onOpenStudy) return "";
  const found = lookupSpot(state.index, setup.family, setup.depth, { flop: setup.board });
  if (!found) return "";
  const exactFlop = hasFlop(found.spot, setup.board);
  return `<p class="meta hd-library">In the library: ${esc(found.spot.name)}. ${esc(found.label)}
    ${exactFlop ? "This flop is solved there." : "This flop isn't solved there yet: Study shows the closest solved texture."}
    <button class="link" data-study="${esc(found.spot.id)}|${esc(setup.board)}">Open in Study</button></p>`;
}

function analysisBox(row) {
  const setup = setupOf(row);
  if (setup.reason) return row.hand.board.length >= 3 && !/didn't see a flop/.test(setup.reason) ? `<p class="hint">Not analyzed after the flop: ${esc(setup.reason)}</p>` : "";
  const running = state.running?.key === row.hand.key;
  const queued = state.queue.includes(row.hand.key);
  if (row.post && !running) {
    return `<p class="meta">Analyzed after the flop ${dateText(row.post.t)}: ${esc(row.post.spot.name)}, pot ${bb(row.post.spot.pot_bb)},
      ${bb(row.post.spot.stack_bb)} behind, ${rakeText(row.post.spot.rake)}, solved to ${row.post.exploitability?.toFixed(2) ?? "?"}% of the pot,
      ${row.post.tree === "library" ? "with the library's bet sizes (your bets count as the nearest one)" : "with this hand's own bet sizes"}.
      <button class="link" data-analyze="${esc(row.hand.key)}">Solve again</button>
      ${row.post.tree === "library" ? `<button class="link" data-exact="${esc(row.hand.key)}">Solve with this hand's exact sizes</button>` : ""}</p>`;
  }
  return `<div class="hd-analyzebox">
    ${running ? progressHtml() : queued ? `<p class="meta">Waiting to be solved…</p>` : `
      <button class="primary" data-analyze="${esc(row.hand.key)}" ${state.server ? "" : "disabled"}>Analyze the flop, turn and river</button>`}
    <p class="hint">${state.server ? `Solves this flop on your local pt-server with both ranges from the chart, the hand's pot and stacks, the library's bet sizes for those stacks${setup.offTree ? " plus this hand's own (one of its bets is far from every library size)" : " (each of your bets counts as the nearest one)"},
      and ${D.handRake(row) ? `the rake at these stakes (${rakeText(setup.spot.rake)})` : `the chart's rake (${rakeText(setup.spot.rake)})`}, then grades
      your decisions in it. It takes a minute or a few, and replaces the solve that's open in the Postflop solver.`
      : "Start the local solver server (pt-server) to analyze play after the flop."}</p>
  </div>`;
}

function progressHtml() {
  const r = state.running;
  const st = r?.status;
  const frac = st?.max_iters ? Math.min(1, st.iteration / st.max_iters) : 0;
  return `<div class="hd-progress"><p class="meta">Solving${r.of > 1 ? ` hand ${r.n} of ${r.of}` : ""}${st?.iteration
    ? `: iteration ${st.iteration}${st.exploitability_pct != null ? `, ${st.exploitability_pct.toFixed(2)}% of the pot` : ""}` : "…"}
    <button class="link" data-stop>Stop</button></p>
    <div class="progress"><span style="width:${frac * 100}%"></span></div></div>`;
}

function wireDetail(body) {
  const el = body.querySelector("#hd-detail");
  el.onclick = (e) => {
    const row = openRow();
    if (!row) return;
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.drill) {
      const [which, i] = t.dataset.drill.split("|");
      if (which === "pre") {
        const d = row.pre.decisions[+i];
        state.hooks.onDrill({ preflop: { pack: row.chart.id, history: d.history } });
      } else {
        state.hooks.onDrill({ hands: { only: `${row.hand.key}|post|${i}` } });
      }
    } else if (t.dataset.openpf !== undefined) {
      const d = row.pre.decisions[+t.dataset.openpf];
      state.hooks.onOpenPreflop({ pack: row.chart.id, history: d.history, cls: d.cls });
    } else if (t.dataset.opensv !== undefined) {
      const d = row.post.decisions[+t.dataset.opensv];
      state.hooks.onOpenSolver({ path: d.history.map((step, j) => ({ step, label: d.line[j] })), solution: "gto", cls: handClass(row.hand.cards) });
    } else if (t.dataset.study) {
      const [spotId, flop] = t.dataset.study.split("|");
      state.hooks.onOpenStudy(spotId, flop, []);
    } else if (t.dataset.analyze) {
      enqueue([t.dataset.analyze]);
    } else if (t.dataset.exact) {
      state.exact.add(t.dataset.exact);
      enqueue([t.dataset.exact]);
    } else if (t.dataset.stop !== undefined) {
      stopQueue();
    }
  };
}

// ---- Analysis after the flop ------------------------------------------------------------------

function analyzable(rows) {
  return rows.filter((r) => !setupOf(r).reason);
}

function analyzeHtml(rows) {
  const can = analyzable(rows);
  const done = can.filter((r) => r.post);
  const left = can.filter((r) => !r.post);
  return `<h3>After the flop <small>${done.length} of ${plural(can.length, "hand")} analyzed</small></h3>
    ${state.running ? progressHtml() : ""}
    ${!state.server ? `<p class="hint">Hands that see a flop heads-up can be solved on the local solver server, which grades every decision you
      made on the flop, turn and river. Start pt-server to do that.</p>`
      : left.length ? `<p class="hint">Each hand is solved on pt-server with both ranges from the chart and the library's bet sizes for its stacks, at
        the stacks it was played with, the biggest pots first, since they put the most EV at stake. That's about a minute a hand. Analyze them all
        before bed and the queue runs through the night: leave this tab open (the screen stays on while it runs).</p>
        <div class="hd-links">${[5, 20].filter((k, i) => i === 0 || left.length > 5).map((k) => `<button class="secondary" data-batch="${k}" ${state.running ? "disabled" : ""}>Analyze the next ${Math.min(k, left.length)}</button>`).join("")}
        ${left.length > 20 ? `<button class="secondary" data-batch="${left.length}" ${state.running ? "disabled" : ""}>Analyze all ${left.length}, about ${Math.max(1, Math.round(left.length / 60))} h</button>` : ""}</div>`
      : can.length ? `<p class="hint">Every hand that saw a flop heads-up is analyzed.</p>` : `<p class="hint">No hand in this window saw a flop heads-up with you in it.</p>`}`;
}

function wireAnalyze(body) {
  body.querySelector("#hd-analyze").onclick = (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.stop !== undefined) return stopQueue();
    const k = +t.dataset.batch;
    if (!k) return;
    const left = analyzable(filtered()).filter((r) => !r.post).sort((a, b) => b.hand.pot - a.hand.pot).slice(0, k);
    enqueue(left.map((r) => r.hand.key));
  };
}

function enqueue(keys) {
  for (const k of keys) if (!state.queue.includes(k) && state.running?.key !== k) state.queue.push(k);
  state.stop = false;
  if (!state.running) runQueue();
  else render();
}

function stopQueue() {
  state.stop = true;
  state.queue = [];
  fetch("api/stop", { method: "POST" }).catch(() => {});
}

/** Keeps the screen awake while the queue runs, where the browser allows it. */
async function holdWake(on) {
  try {
    if (on && !state.wakeLock && navigator.wakeLock) state.wakeLock = await navigator.wakeLock.request("screen");
    if (!on && state.wakeLock) {
      await state.wakeLock.release();
      state.wakeLock = null;
    }
  } catch {
    state.wakeLock = null;
  }
}

async function runQueue() {
  const of = state.queue.length;
  if (of > 3) holdWake(true);
  let n = 0;
  let error = "";
  while (state.queue.length && !state.stop) {
    const key = state.queue.shift();
    const row = state.rows.find((r) => r.hand.key === key);
    if (!row) continue;
    n++;
    state.running = { key, status: null, n, of };
    render();
    try {
      await D.analyzeHand(row, {
        exact: state.exact.has(key),
        onStatus: (status) => {
          if (!state.running) return;
          state.running.status = status;
          // Only the progress lines change while a solve runs.
          state.root.querySelectorAll(".hd-progress").forEach((el) => (el.outerHTML = progressHtml()));
        },
      });
      state.exact.delete(key);
    } catch (e) {
      error = e.message === "busy" ? "A solve is running in the Postflop solver. Let it finish (or stop it), then analyze."
        : e.message === "no-server" ? "The solver server isn't running." : e.message;
      if (e.message === "busy" || e.message === "no-server") state.queue = [];
    }
  }
  state.running = null;
  state.stop = false;
  holdWake(false);
  state.message = error ? `Analysis stopped: ${error}` : state.message;
  await refreshHands();
}

// ---- Import ------------------------------------------------------------------------------------

function importPanel(first) {
  return `<section class="panel hd-import" id="hd-import">
    <h3>${first ? "Import your hand histories" : "Import more hands"}</h3>
    ${first ? `<p>Load the hand histories your poker site saves, and every preflop decision you made is graded against the solver's
      charts: the EV each one lost, the situations where you lose the most, and your costliest hands. Hands that see a flop can be
      solved on the local solver to grade the play after it too. Your mistakes become drills.</p>` : ""}
    <div class="hd-drop" id="hd-drop">
      <p>Drop hand history files here</p>
      <label class="hd-pick">Choose files<input type="file" id="hd-file" multiple accept=".txt,text/plain"></label>
    </div>
    <details class="hd-paste"><summary>Or paste hands</summary>
      <textarea id="hd-text" rows="5" placeholder="PokerStars Hand #…"></textarea>
      <button class="secondary" id="hd-paste">Import pasted hands</button>
    </details>
    <p class="hint">PokerStars and GGPoker (PokerCraft) cash games of No-Limit Hold'em. Hands are kept in this browser only${state.persistent ? "" : " (this browser can't save them, so they're gone when you close the page)"}.</p>
    <p class="hd-msg" id="hd-msg">${esc(state.message)}</p>
    ${first ? "" : `<button class="link" id="hd-clear">Delete all hands</button>`}
  </section>`;
}

function wireImport(body) {
  const el = body.querySelector("#hd-import");
  if (!el) return;
  const msg = el.querySelector("#hd-msg");
  const run = async (texts) => {
    msg.textContent = "Reading…";
    state.importing = true;
    let read = 0;
    let added = 0;
    const skipped = new Map();
    for (const text of texts) {
      const r = await D.importText(text);
      read += r.read;
      added += r.added;
      for (const s of r.skipped) skipped.set(s.reason, (skipped.get(s.reason) || 0) + 1);
    }
    state.importing = false;
    const skip = [...skipped].map(([reason, n]) => `${n} ${reason.replace(/\.$/, "").toLowerCase()}`).join("; ");
    state.message = read || skipped.size
      ? `${plural(added, "new hand")} imported${read > added ? `, ${read - added} already here` : ""}.${skip ? ` Skipped: ${skip}.` : ""}`
      : "No hands found. Hand histories start with a line like “PokerStars Hand #…” or “Poker Hand #…”.";
    msg.textContent = state.message;
    if (!added) return;
    state.notice = state.message;
    await refreshHands();
  };
  el.querySelector("#hd-file").onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    run(await Promise.all(files.map((f) => f.text())));
  };
  const drop = el.querySelector("#hd-drop");
  drop.ondragover = (e) => {
    e.preventDefault();
    drop.classList.add("over");
  };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = async (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) run(await Promise.all(files.map((f) => f.text())));
  };
  el.querySelector("#hd-paste").onclick = () => {
    const t = el.querySelector("#hd-text");
    if (t.value.trim()) run([t.value]);
    t.value = "";
  };
  const clear = el.querySelector("#hd-clear");
  if (clear) {
    clear.onclick = async () => {
      if (!clear.dataset.armed) {
        clear.dataset.armed = "1";
        clear.textContent = "Click again to delete every imported hand and analysis";
        return;
      }
      await D.clearAll();
      state.open = null;
      state.message = "";
      await refreshHands();
    };
  }
}

function ungradedHtml(rows) {
  const groups = new Map();
  let n = 0;
  for (const r of rows) {
    if (r.sum.decisions || !r.pre.reason) continue;
    n++;
    const g = reasonGroup(r.pre.reason);
    groups.set(g, (groups.get(g) || 0) + 1);
  }
  if (!n) return "";
  return `<section class="panel"><h3>Not graded <small>${plural(n, "hand")}</small></h3>
    <table class="combos pg-numbers"><tbody>${[...groups].sort((a, b) => b[1] - a[1]).map(([g, k]) => `<tr><td>${esc(g)}</td><td>${k}</td></tr>`).join("")}</tbody></table>
    <p class="hint">These hands don't fit a 6-max chart, so nothing in them is graded. Show them with “Not graded” in the list.</p></section>`;
}

/** What each stake takes, measured from the hands in this window, and what you paid. */
/**
 * The stacks you play: every hand's effective stack, counted at the library depth closest to it.
 * The mix is saved for the Drill's "mix depths like my games" and the library's build order.
 */
function stacksHtml(rows) {
  if (!rows.length) return "";
  const counts = Object.fromEntries(DEPTHS.map((d) => [d, 0]));
  let short = 0, deep = 0;
  for (const r of rows) {
    const eff = H.effectiveStack(r.hand);
    if (eff < 33) short++;
    else if (eff > 310) deep++;
    counts[nearestDepth(eff)]++;
  }
  const n = rows.length;
  const mix = Object.fromEntries(DEPTHS.map((d) => [d, counts[d] / n]));
  setDepthMix(mix, n);
  const top = Math.max(...Object.values(mix), 0.01);
  return `<section class="panel hd-stacks"><h3>Stacks you play <small>${plural(n, "hand")}</small></h3>
    ${DEPTHS.map((d) => `<div class="hd-stackrow"><span>${d}bb</span>
      <div class="hd-stackbar"><i style="width:${(mix[d] / top) * 100}%"></i></div>
      <b>${(mix[d] * 100).toFixed(0)}%</b><small title="The share the library's build order assumed before your hands">${Math.round(ASSUMED_DEPTH_MIX[d] * 100)}% assumed</small></div>`).join("")}
    <p class="hint">Each hand counts at the solved depth closest to its effective stack (the smaller of yours and the biggest other
      stack).${short || deep ? ` ${short ? `${plural(short, "hand")} under 33bb` : ""}${short && deep ? " and " : ""}${deep ? `${plural(deep, "hand")} over 310bb` : ""} ${short + deep === 1 ? "is" : "are"} outside the library's depths.` : ""}
      ${n >= 50 ? "The Drill's mixed stacks follow this mix." : "With 50 hands or more, the Drill's mixed stacks follow this mix."}</p></section>`;
}

function rakeHtml(rows) {
  const stakes = measureRake(rows.map((r) => r.hand)).filter((s) => s.n);
  if (!stakes.length) return "";
  const paid = stakes.reduce((t, s) => t + s.paid_bb, 0);
  const n = stakes.reduce((t, s) => t + s.n, 0);
  const lines = stakes.map((s) => `<tr>
      <td>${esc(s.site)} ${esc(s.stakes)}<small>${plural(s.n, "hand")}${s.rough && s.raked ? ", few raked: rough" : ""}</small></td>
      <td>${s.raked ? `${+(s.rate * 100).toFixed(1)}%` : "none"}</td>
      <td>${s.cap_bb ? bb(s.cap_bb) : s.raked ? `<span class="meta" title="No pot in your hands was taken a capped amount. The largest rake was ${bb(s.largest_bb)}.">not seen</span>` : "–"}</td>
      <td>${s.raked && s.nfnd !== null ? (s.nfnd ? "yes" : "no") : "–"}</td>
      <td>${s.n >= 100 ? `${s.per100.toFixed(1)}bb/100` : bb(s.paid_bb)}</td></tr>`).join("");
  return `<section class="panel hd-rake"><h3>Rake <small>you paid ${bb(paid)}${n >= 100 ? `, ${((paid / n) * 100).toFixed(1)}bb per 100 hands` : ""}</small></h3>
    <div class="scroll"><table class="combos hd-raketable">
      <thead><tr><th>Stakes</th><th>Rate</th><th>Cap</th><th title="Pots that end before the flop aren't raked">No flop, no drop</th><th>You paid</th></tr></thead>
      <tbody>${lines}</tbody>
    </table></div>
    <p class="hint">Measured from your hands: the share of the pot taken below the cap, the most taken from one pot, and your share of
      the rake by what you put in each pot. Each stake's rake picks raked or unraked charts and is used when a hand is analyzed after
      the flop, and the Postflop, Multiway and Preflop solvers offer it as a rake preset.</p></section>`;
}

// ---- The Progress tab's panel ---------------------------------------------------------------------

let panelRows = null;
let panelLoading = false;

/** A panel for the Progress tab: your hands at the table in the same window. */
export function handsProgressPanel({ onOpen, refresh }) {
  D.onHandsChange(() => {
    panelRows = null;
  });
  return {
    render({ from, to }) {
      if (!panelRows) {
        if (!panelLoading) {
          panelLoading = true;
          D.loadRows().then((rows) => {
            panelRows = rows;
            panelLoading = false;
            if (rows.length) refresh();
          }).catch(() => (panelLoading = false));
        }
        return null;
      }
      if (!panelRows.length) return null;
      const rows = panelRows.filter((r) => r.hand.t >= from && r.hand.t < to);
      const entries = H.decisionEntries(rows);
      const t = P.summarize(entries);
      const r = P.rates(t);
      const leaks = P.leakTable(entries).slice(0, 3);
      const pre = entries.filter((e) => e.cat !== undefined).reduce((s, e) => s + e.loss, 0);
      return `<section class="panel pg-hands">
        <h3>At the table <small>your imported hands</small></h3>
        ${rows.length ? `<div class="pg-kpis">
          <div class="pg-tile"><span>Hands</span><b>${rows.length.toLocaleString()}</b><small>${plural(t.n, "graded decision")}</small></div>
          <div class="pg-tile"><span>Correct</span><b>${t.n ? pct(r.acc) : "–"}</b><small>decisions the solver agrees with</small></div>
          <div class="pg-tile"><span>Preflop EV lost</span><b>${rows.length >= 100 ? `${((pre / rows.length) * 100).toFixed(1)}bb` : `${pre.toFixed(2)}bb`}</b>
            <small>${rows.length >= 100 ? "per 100 hands" : `in ${plural(rows.length, "hand")}`}</small></div>
        </div>
        ${leaks.length ? `<p class="meta">Costliest at the table: ${leaks.map((l) => `${esc(l.label)} (${l.loss.toFixed(1)}bb)`).join(", ")}.</p>` : ""}`
        : `<p class="hint">No imported hands in this window.</p>`}
        <button class="link" data-pg-hands>Open your hands</button>
      </section>`;
    },
    wire(root) {
      root.querySelector("[data-pg-hands]")?.addEventListener("click", () => onOpen());
    },
  };
}
