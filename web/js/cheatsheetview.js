// Cheat sheets tab: printable, simplified preflop charts, per chart (stack depth, rake, straddle
// or antes) and per player type, with what to change after the flop against that type.

import * as S from "./cheatsheet.js";
import * as pf from "./pfpack.js";
import { loadCharts } from "./handdata.js";
import { gridClass } from "./cards.js";

const GROUPS = [
  ["open", "Opening", "First in: open these, fold the rest."],
  ["vsOpen", "Against an open", "3-bet, call or fold, by your seat and the opener's."],
  ["vs3bet", "Against a 3-bet", "You opened and got 3-bet: 4-bet, call or fold."],
];

const state = { root: null, charts: [], settings: {}, sheet: null };

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x) => `${Math.round(x * 100)}%`;

export async function initSheets(root) {
  state.root = root;
  state.settings = { chart: "100bb", type: "gto", groups: ["open", "vsOpen", "vs3bet"], labels: true, ...S.loadSheetSettings() };
  root.innerHTML = `<div class="sheets"><p class="hint">Loading the charts…</p></div>`;
  state.charts = await loadCharts();
  if (!state.charts.length) {
    root.innerHTML = `<p class="panel error">No preflop charts found in data/preflop/.</p>`;
    return;
  }
  if (!state.charts.some((c) => c.id === state.settings.chart)) state.settings.chart = state.charts[0].id;
  render();
}

function save() {
  S.saveSheetSettings(state.settings);
}

function render() {
  const st = state.settings;
  const chart = state.charts.find((c) => c.id === st.chart);
  const type = S.TYPES.find((t) => t.id === st.type) || S.TYPES[0];
  state.sheet = S.buildSheet(chart.pack, type.id);
  state.root.innerHTML = `<div class="sheets">
    <aside class="panel cs-controls">
      <h3>Cheat sheet</h3>
      <label>Chart <select id="cs-chart">${state.charts.map((c) => `<option value="${esc(c.id)}" ${c.id === st.chart ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
      <p class="meta">${esc(chart.description || pf.configSummary(chart.pack.config))}</p>
      <label>Against <select id="cs-type">${S.TYPES.map((t) => `<option value="${t.id}" ${t.id === type.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>
      <p class="meta">${esc(type.blurb)}</p>
      <fieldset class="cs-groups"><legend>Sections</legend>
        ${GROUPS.map(([id, name]) => `<label><input type="checkbox" value="${id}" ${st.groups.includes(id) ? "checked" : ""}> ${name}</label>`).join("")}
        <label><input type="checkbox" id="cs-labels" ${st.labels ? "checked" : ""}> Hand names in the grids</label>
      </fieldset>
      <button class="primary" id="cs-print">Print or save as PDF</button>
      <p class="hint">Each hand takes the action the solver takes with it most often, so the sheet is one clear answer per hand.
        Against a player type the ranges move by rules of thumb, not a solve.</p>
    </aside>
    <article class="cs-sheet ${st.labels ? "" : "nolabels"}" id="cs-sheet">${sheetHtml(chart, type)}</article>
  </div>`;
  wire();
}

function sheetHtml(chart, type) {
  const sh = state.sheet;
  const gto = type.id === "gto";
  const head = `<div class="cs-head">
      <h2>${esc(chart.name)}${gto ? "" : ` · against a ${esc(type.name.toLowerCase())}`}</h2>
      <p>${esc(pf.configSummary(chart.pack.config))}</p>
      <p class="cs-legend"><span><i class="cs-k raise"></i>Raise</span><span><i class="cs-k call"></i>Call</span><span><i class="cs-k fold"></i>Fold</span><span><i class="cs-k out"></i>Not in your range here</span></p>
      <p class="cs-cost">${gto
        ? `Playing this sheet instead of the full chart costs ${sh.cost < 0.1 ? "less than 0.1" : sh.cost.toFixed(1)}bb per 100 hands: the mixed hands are close either way.`
        : `If they actually play like the solver, these changes cost ${sh.cost.toFixed(1)}bb per 100 hands in these spots. Use them once your reads say the player is a ${esc(type.name.toLowerCase())}.`}</p>
    </div>`;
  const notes = gto ? "" : `<section class="cs-notes">
      <div><h3>Before the flop</h3>${sh.why.length ? `<ul>${sh.why.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : "<p>Play the chart: this type's mistakes are after the flop.</p>"}</div>
      <div><h3>After the flop</h3><ul>${sh.postflop.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>
    </section>`;
  const groups = GROUPS.filter(([id]) => state.settings.groups.includes(id)).map(([id, name, hint]) => {
    const spots = sh.spots.filter((s) => s.group === id);
    if (!spots.length) return "";
    return `<section class="cs-group"><h3>${name} <small>${hint}</small></h3>
      <div class="cs-cards">${spots.map(cardHtml).join("")}</div></section>`;
  }).join("");
  return head + notes + groups;
}

function cardHtml(s) {
  const raise = S.classesOf(s, "raise");
  const call = S.classesOf(s, "call");
  const cells = [];
  for (let r = 0; r < 13; r++) {
    for (let c = 0; c < 13; c++) {
      const cls = gridClass(r, c);
      const i = pf.CLASS_INDEX.get(cls);
      const kind = s.plays.get(i) || "out";
      cells.push(`<span class="${kind}">${cls}</span>`);
    }
  }
  const verb = s.verb;
  const line = [
    `${verb} ${pct(s.share.raise)}`,
    s.share.call > 0.0005 ? `call ${pct(s.share.call)}` : "",
  ].filter(Boolean).join(", ");
  return `<div class="cs-card">
    <h4>${esc(s.name)}<small>${esc(line)}</small></h4>
    <div class="cs-grid">${cells.join("")}</div>
    <p class="cs-range"><b>${esc(s.label)}:</b> ${esc(S.shortRange(raise)) || "nothing"}</p>
    ${call.size ? `<p class="cs-range"><b>Call:</b> ${esc(S.shortRange(call))}</p>` : ""}
  </div>`;
}

function wire() {
  const $ = (q) => state.root.querySelector(q);
  $("#cs-chart").onchange = (e) => {
    state.settings.chart = e.target.value;
    save();
    render();
  };
  $("#cs-type").onchange = (e) => {
    state.settings.type = e.target.value;
    save();
    render();
  };
  state.root.querySelectorAll(".cs-groups input[value]").forEach((box) => {
    box.onchange = () => {
      state.settings.groups = [...state.root.querySelectorAll(".cs-groups input[value]:checked")].map((b) => b.value);
      save();
      render();
    };
  });
  $("#cs-labels").onchange = (e) => {
    state.settings.labels = e.target.checked;
    save();
    $("#cs-sheet").classList.toggle("nolabels", !e.target.checked);
  };
  $("#cs-print").onclick = () => window.print();
}
