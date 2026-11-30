// The Range builder tab: paint your range for a preflop spot on the 13x13 grid, then compare it
// with the chart's (rangebuilder.js).

import * as RB from "./rangebuilder.js";
import * as pf from "./pfpack.js";
import { renderGrid } from "./grid.js";

const AMOUNTS = [1, 0.75, 0.5, 0.25];
const VIEWS = [["solver", "The solver's range"], ["diff", "Where you differ"]];

const ui = {
  root: null, hooks: {}, packs: [], packId: null, pack: null, list: [], sit: null, at: null,
  painted: null, brush: 1, amount: 1, compared: false, view: "diff", picked: null, saved: {}, painting: false,
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;
const packCache = new Map();

function loadPack(id) {
  if (!packCache.has(id)) {
    const meta = ui.packs.find((p) => p.id === id);
    const p = fetch(`data/preflop/${meta.file}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${meta.file}: HTTP ${r.status}`))));
    packCache.set(id, p);
    p.catch(() => packCache.delete(id));
  }
  return packCache.get(id);
}

export async function initRangeBuilder(root, hooks = {}) {
  ui.root = root;
  ui.hooks = hooks;
  ui.saved = RB.loadRanges();
  const index = await fetch("data/preflop/index.json").then((r) => (r.ok ? r.json() : { packs: [] })).catch(() => ({ packs: [] }));
  ui.packs = index.packs || [];
  if (!ui.packs.length) {
    root.innerHTML = `<p class="panel">No preflop charts found in <code>data/preflop/</code>.</p>`;
    return;
  }
  root.innerHTML = `
    <div class="builder">
      <aside class="panel controls">
        <h3>Build a range</h3>
        <label>Chart <select id="rb-pack">${ui.packs.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select></label>
        <label>Spot <select id="rb-sit"></select></label>
        <p class="meta" id="rb-line"></p>
        <label>Paint with</label>
        <div class="rb-brushes" id="rb-brush"></div>
        <div class="tabs rb-amounts" id="rb-amount">${AMOUNTS.map((a) => `<button data-amount="${a}">${a * 100}%</button>`).join("")}</div>
        <p class="hint">Click or drag across hands to paint them. 100% plays the hand that way every time; less mixes it with folding. Paint Fold to clear a hand.</p>
        <label>Or type hands for the brush <input id="rb-text" placeholder="e.g. 22+, ATs+, KQs, A5s:0.5"></label>
        <div class="rb-buttons">
          <button class="secondary" id="rb-type">Paint these</button>
          <button class="secondary" id="rb-clear">Clear</button>
        </div>
      </aside>
      <section class="panel rb-mine">
        <div class="rb-head"><h3>Your range</h3><span class="meta" id="rb-size"></span></div>
        <div id="rb-grid" class="rb-paint"></div>
        <div class="rb-legend" id="rb-legend"></div>
        <div class="next"><button class="primary" id="rb-compare">Compare with the solver</button></div>
      </section>
      <section class="panel rb-result" id="rb-result">
        <h3>How close is it?</h3>
        <p class="hint">Paint the hands you'd play, then compare. Every hand you play differently from the chart is scored by the EV it gives up, weighted by how often you hold it here.</p>
      </section>
    </div>`;
  const $ = (s) => root.querySelector(s);
  $("#rb-pack").onchange = (e) => selectPack(e.target.value);
  $("#rb-sit").onchange = (e) => selectSituation(e.target.value);
  $("#rb-brush").onclick = (e) => {
    const b = e.target.closest("button[data-a]");
    if (!b) return;
    ui.brush = +b.dataset.a;
    renderBrushes();
  };
  $("#rb-amount").onclick = (e) => {
    const b = e.target.closest("button[data-amount]");
    if (!b) return;
    ui.amount = +b.dataset.amount;
    renderBrushes();
  };
  $("#rb-type").onclick = () => {
    const text = $("#rb-text").value.trim();
    if (!text) return;
    ui.painted = RB.paintText(ui.painted, ui.at.node.a, ui.brush, text);
    changed();
  };
  $("#rb-text").onkeydown = (e) => {
    if (e.key === "Enter") $("#rb-type").click();
  };
  $("#rb-clear").onclick = () => {
    ui.painted = new Array(169).fill(null);
    ui.compared = false;
    changed();
  };
  $("#rb-compare").onclick = () => {
    ui.compared = true;
    renderResult();
    $("#rb-result").scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  };
  wirePainting($("#rb-grid"));
  await selectPack(ui.packs.find((p) => p.id === "100bb")?.id || ui.packs[0].id);
}

async function selectPack(id) {
  ui.packId = id;
  ui.root.querySelector("#rb-pack").value = id;
  ui.pack = await loadPack(id);
  ui.list = RB.situations(ui.pack);
  const sel = ui.root.querySelector("#rb-sit");
  sel.innerHTML = RB.GROUPS.map(([g, label]) => {
    const list = ui.list.filter((s) => s.group === g);
    return list.length ? `<optgroup label="${label}">${list.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${savedMark(s)}</option>`).join("")}</optgroup>` : "";
  }).join("");
  const keep = ui.sit && ui.list.find((s) => s.name === ui.sit.name);
  selectSituation((keep || ui.list[0]).id);
}

function savedMark(s) {
  const saved = ui.saved[RB.rangeKey(ui.packId, s.history)];
  return saved?.grade ? ` · ${saved.grade}` : "";
}

function selectSituation(id) {
  ui.sit = ui.list.find((s) => s.id === id);
  ui.root.querySelector("#rb-sit").value = id;
  ui.at = pf.walk(ui.pack, ui.sit.history);
  const saved = ui.saved[RB.rangeKey(ui.packId, ui.sit.history)];
  ui.painted = saved?.painted?.length === 169 ? saved.painted : new Array(169).fill(null);
  ui.compared = false;
  ui.picked = null;
  const raise = ui.at.node.a.findIndex(([k]) => k === "raise");
  ui.brush = raise >= 0 ? raise : ui.at.node.a.findIndex(([k]) => k !== "fold");
  const line = ui.at.line.filter((st) => st.kind !== "fold");
  const dead = ui.at.invested.reduce((a, b) => a + b, 0);
  ui.root.querySelector("#rb-line").textContent = `${line.length ? pf.lineText(ui.at.line) + ". " : ""}${pf.SEATS[ui.sit.seat]} to act, ${+dead.toFixed(2)}bb in the pot. ${pf.configSummary(ui.pack.config)}.`;
  renderBrushes();
  renderMine();
  renderResult();
}

function changed() {
  const key = RB.rangeKey(ui.packId, ui.sit.history);
  const any = ui.painted.some(Boolean);
  if (any) ui.saved[key] = { painted: ui.painted, t: Date.now(), grade: ui.saved[key]?.grade };
  else delete ui.saved[key];
  RB.saveRanges(ui.saved);
  renderMine();
  renderResult();
}

const label = (i) => pf.actionLabel(ui.at.node.a[i][0], ui.at.node.a[i][1], ui.at.level);
const color = (i) => pf.actionColor(ui.at.node.a, i);

function renderBrushes() {
  const actions = ui.at.node.a;
  ui.root.querySelector("#rb-brush").innerHTML = actions.map((_, i) => `<button data-a="${i}" class="${i === ui.brush ? "active" : ""}">
      <i style="background:${color(i)}"></i>${esc(label(i))}</button>`).join("");
  ui.root.querySelectorAll("#rb-amount button").forEach((b) => b.classList.toggle("active", +b.dataset.amount === ui.amount));
  const passive = RB.defaultMix(actions).indexOf(1);
  ui.root.querySelector("#rb-amount").hidden = ui.brush === passive;
}

/** A grid cell for a painted (or solver) mix. */
function mixCell(mix, c, reach) {
  if (!RB.inRange(reach, c)) return null;
  const actions = ui.at.node.a;
  const passive = RB.defaultMix(actions).indexOf(1);
  return {
    fill: 1,
    segments: mix.map((f, i) => ({ color: i === passive ? "transparent" : color(i), frac: f })).filter((s, i) => i !== passive).concat([{ color: "transparent", frac: mix[passive] }]),
  };
}

function renderMine() {
  const reach = ui.at.reach[ui.sit.seat];
  const el = ui.root.querySelector("#rb-grid");
  renderGrid(el, {
    cell: (cls) => {
      const c = pf.CLASS_INDEX.get(cls);
      const info = mixCell(RB.mixOf(ui.painted, ui.at.node.a, c), c, reach);
      if (info && ui.picked === cls) info.marked = true;
      return info;
    },
    selected: ui.picked,
  });
  el.onclick = null;
  const cmp = RB.compareRange(ui.at.node, reach, ui.painted);
  const passive = RB.defaultMix(ui.at.node.a).indexOf(1);
  ui.root.querySelector("#rb-size").textContent = `You play ${pct(cmp.play.yours)} of the hands that get here (${Math.round(cmp.combos)} combos)`;
  ui.root.querySelector("#rb-legend").innerHTML = ui.at.node.a.map((_, i) => (i === passive ? "" : `<span><i style="background:${color(i)}"></i>${esc(label(i))} ${pct(cmp.yours[i])}</span>`)).join("");
}

/** Click-and-drag painting, with the mouse or a finger. */
function wirePainting(el) {
  const at = (e) => document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".cell")?.dataset.cls;
  let last = null;
  const apply = (cls) => {
    if (!cls || cls === last) return;
    last = cls;
    const c = pf.CLASS_INDEX.get(cls);
    if (!RB.inRange(ui.at.reach[ui.sit.seat], c)) return;
    ui.painted = ui.painted.slice();
    ui.painted[c] = RB.paintMix(ui.painted[c], ui.at.node.a, ui.brush, ui.amount);
    if (ui.painted[c].every((f, i) => f === RB.defaultMix(ui.at.node.a)[i])) ui.painted[c] = null;
    changed();
  };
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    ui.painting = true;
    last = null;
    e.preventDefault();
    apply(at(e));
  });
  el.addEventListener("pointermove", (e) => {
    if (ui.painting) apply(at(e));
  });
  window.addEventListener("pointerup", () => (ui.painting = false));
  window.addEventListener("pointercancel", () => (ui.painting = false));
}

function renderResult() {
  const el = ui.root.querySelector("#rb-result");
  if (!ui.compared) {
    el.innerHTML = `<h3>How close is it?</h3>
      <p class="hint">Paint the hands you'd play, then compare. Every hand you play differently from the chart is scored by the EV it gives up, weighted by how often you hold it here.</p>`;
    return;
  }
  const reach = ui.at.reach[ui.sit.seat];
  const cmp = RB.compareRange(ui.at.node, reach, ui.painted);
  const g = RB.rangeGrade(cmp);
  const key = RB.rangeKey(ui.packId, ui.sit.history);
  if (ui.saved[key] && ui.saved[key].grade !== g.label) {
    ui.saved[key].grade = g.label;
    RB.saveRanges(ui.saved);
    const opt = ui.root.querySelector(`#rb-sit option[value="${CSS.escape(ui.sit.id)}"]`);
    if (opt) opt.textContent = `${ui.sit.name}${savedMark(ui.sit)}`;
  }
  const passive = RB.defaultMix(ui.at.node.a).indexOf(1);
  const rows = ui.at.node.a.map((_, i) => `<tr><td><i style="background:${color(i)}"></i>${esc(label(i))}</td><td>${pct(cmp.yours[i])}</td><td>${pct(cmp.solver[i])}</td></tr>`).join("");
  const mistakes = cmp.mistakes.slice(0, 12).map((m) => {
    const t = RB.mistakeText(m, ui.at.node.a, ui.at.level);
    return `<li data-cls="${m.cls}" class="${ui.picked === m.cls ? "picked" : ""}"><b>${t.hand}</b> <span>You: ${esc(t.yours)}. Solver: ${esc(t.solver)}.</span>
      <small class="meta">${t.loss.toFixed(2)}bb a hand</small></li>`;
  }).join("");
  el.innerHTML = `
    <h3>How close is it? <span class="verdict-chip ${g.cls}">${g.label}</span></h3>
    <div class="stats">
      <div><b>${pct(cmp.agree)}</b><span>of the range played like the solver</span></div>
      <div><b>${cmp.loss100.toFixed(1)}bb</b><span>EV given up per 100 times you're here</span></div>
      <div><b>${pct(cmp.play.yours)}</b><span>of hands you play</span></div>
      <div><b>${pct(cmp.play.solver)}</b><span>the solver plays</span></div>
    </div>
    <table class="combos rb-mix"><thead><tr><th>Action</th><th>You</th><th>Solver</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="tabs" id="rb-view">${VIEWS.map(([id, name]) => `<button data-view="${id}" class="${id === ui.view ? "active" : ""}">${name}</button>`).join("")}</div>
    <div id="rb-grid2" class="rb-small"></div>
    <p class="hint">${ui.view === "diff"
      ? "Red: you play the hand more than the solver; blue: less; the number is the EV it costs per hand. Faint cells match."
      : "The chart's mix for each hand. Click a hand to see it."}</p>
    ${mistakes ? `<h3 class="statshead">Costliest differences</h3><ol class="rb-mistakes">${mistakes}</ol>` : `<p>No hand costs more than 0.005bb. That's the solver's range.</p>`}
    <p class="statlinks">${ui.hooks.onOpenPreflop ? `<button class="link" id="rb-open">Open this spot in the Preflop solver</button>` : ""}${ui.hooks.onDrill ? `<button class="link" id="rb-drill">Drill this spot</button>` : ""}<button class="link" id="rb-copy">Start from the solver's range</button></p>`;
  el.querySelector("#rb-view").onclick = (e) => {
    const v = e.target.closest("button")?.dataset.view;
    if (!v) return;
    ui.view = v;
    renderResult();
  };
  el.querySelector(".rb-mistakes")?.addEventListener("click", (e) => {
    const cls = e.target.closest("li")?.dataset.cls;
    if (!cls) return;
    ui.picked = ui.picked === cls ? null : cls;
    renderMine();
    renderResult();
  });
  el.querySelector("#rb-open")?.addEventListener("click", () => ui.hooks.onOpenPreflop({ pack: ui.packId, history: ui.sit.history, cls: ui.picked }));
  el.querySelector("#rb-drill")?.addEventListener("click", () => ui.hooks.onDrill({ preflop: { pack: ui.packId, history: ui.sit.history } }));
  el.querySelector("#rb-copy").onclick = () => {
    ui.painted = RB.solverPainted(ui.at.node, reach);
    changed();
  };
  const byClass = new Map(cmp.classes.map((x) => [x.cls, x]));
  const grid = el.querySelector("#rb-grid2");
  renderGrid(grid, {
    cell: (cls) => {
      const x = byClass.get(cls);
      if (!x) return null;
      if (ui.view === "solver") {
        const info = mixCell(x.sf, x.c, reach);
        if (ui.picked === cls) info.marked = true;
        return info;
      }
      const more = 1 - x.yf[passive] - (1 - x.sf[passive]);
      const tint = x.loss < 0.005 && x.diff < 0.15 ? "var(--cell-empty)" : more > 0.02 ? "var(--bad)" : more < -0.02 ? "var(--act-fold)" : "var(--ok)";
      return {
        fill: x.loss < 0.005 && x.diff < 0.15 ? 1 : Math.max(0.25, Math.min(1, x.diff)),
        segments: [{ color: tint, frac: 1 }],
        label: x.loss >= 0.01 ? x.loss.toFixed(2) : "",
        marked: ui.picked === cls,
      };
    },
    selected: ui.picked,
    onClick: (cls) => {
      ui.picked = ui.picked === cls ? null : cls;
      renderMine();
      renderResult();
    },
  });
  if (ui.picked && byClass.get(ui.picked)) {
    const x = byClass.get(ui.picked);
    const t = RB.mistakeText(x, ui.at.node.a, ui.at.level);
    grid.insertAdjacentHTML("afterend", `<p class="rb-picked"><b>${x.cls}</b>: you ${esc(t.yours || "fold")}, the solver ${esc(t.solver)}. EV by action: ${
      ui.at.node.a.map((_, i) => `${esc(label(i))} ${x.ev[i] >= 0 ? "+" : ""}${x.ev[i].toFixed(2)}bb`).join(", ")} (against folding).${x.loss >= 0.005 ? ` Your mix gives up ${x.loss.toFixed(2)}bb.` : ""}</p>`);
  }
}
