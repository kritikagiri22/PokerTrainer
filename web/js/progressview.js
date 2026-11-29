// Progress tab: a dashboard of your drill results over time. Accuracy and EV lost per day or
// week, the situations that cost you the most and whether they're improving, the grade mix,
// streets, seats and recent sessions. Click a situation to see only it; Drill sends you there.

import * as P from "./progress.js";
import * as R from "./review.js";
import { profileById } from "./profiles.js";

const RANGES = [["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["all", "All time"]];
const PREFS = "pokertrainer.progress.v1";
const GRADE_COLORS = ["var(--grade-0)", "var(--grade-1)", "var(--grade-2)", "var(--grade-3)"];

const state = {
  root: null,
  onDrill: null,
  range: "30d",
  src: "all",
  leak: null, // a situation id: only its decisions
  open: new Set(), // situations whose spots are shown
  tables: new Set(), // charts shown as tables
  data: { log: [], daily: {} },
  extras: [], // more panels, e.g. your imported hands: {render({range, from, to}) => html | null, wire(root)}
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x) => `${Math.round(x * 100)}%`;
const bbs = (x, d = 2) => `${x.toFixed(d)}bb`;
const typeName = (id) => profileById(id)?.name || id;

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) || "{}");
    if (RANGES.some(([id]) => id === p.range)) state.range = p.range;
    if (p.src === "all" || P.SOURCE_NAME[p.src]) state.src = p.src;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ range: state.range, src: state.src }));
  } catch {}
}

export async function initProgress(root, { onDrill } = {}) {
  state.root = root;
  state.onDrill = onDrill;
  loadPrefs();
  root.innerHTML = `
    <div class="progressview">
      <div class="pg-filters" id="pg-filters"></div>
      <div id="pg-body"></div>
    </div>`;
  let resize;
  window.addEventListener("resize", () => {
    clearTimeout(resize);
    resize = setTimeout(() => {
      if (root.isConnected && !root.hidden) renderCharts();
    }, 150);
  });
  refreshProgress();
}

/** Adds a panel to the bottom of the dashboard: {render(window) => html | null, wire(root)}. */
export function addProgressPanel(panel) {
  state.extras.push(panel);
  if (state.root) refreshProgress();
}

/** Reads the log again and redraws: the Drill may have added decisions since. */
export function refreshProgress() {
  if (!state.root) return;
  state.data = P.loadDrillData();
  render();
}

function window_() {
  const { log, daily } = state.data;
  return P.rangeBounds(state.range, Date.now(), P.earliest(log, daily));
}

function current() {
  const { from, to } = window_();
  return P.filterEntries(state.data.log, { from, to, src: state.src, leak: state.leak, name: typeName });
}

function render() {
  renderFilters();
  const body = state.root.querySelector("#pg-body");
  const { log, daily } = state.data;
  const win = window_();
  const totals = P.windowTotals(log, daily, { ...win, src: state.src, leak: state.leak, name: typeName });
  const extras = state.extras.map((p) => p.render({ range: state.range, ...win })).filter(Boolean).join("");
  const wireExtras = () => state.extras.forEach((p) => p.wire?.(body));
  if (!log.length && !Object.keys(daily).length) {
    body.innerHTML = `<div class="panel pg-empty">
      <h3>Nothing to show yet</h3>
      <p class="hint">Every decision you answer in the Drill is scored by the EV it loses against the solver. Answer a few and this page
        shows how accurate you are, where you lose the most and whether it's getting better.</p>
      ${state.onDrill ? `<button class="primary" id="pg-start">Go to the Drill</button>` : ""}
    </div>${extras}`;
    body.querySelector("#pg-start")?.addEventListener("click", () => state.onDrill({}));
    wireExtras();
    return;
  }
  const entries = current();
  body.innerHTML = `
    <div class="pg-kpis" id="pg-kpis"></div>
    ${reviewsHtml(win)}
    ${totals.n ? `
    <div class="pg-charts">
      <figure class="panel pg-chart" data-chart="acc"><figcaption><h3>Correct answers</h3><button class="link" data-table="acc"></button></figcaption>
        <div class="pg-plot"></div><div class="pg-table"></div></figure>
      <figure class="panel pg-chart" data-chart="loss"><figcaption><h3>EV lost per decision</h3><button class="link" data-table="loss"></button></figcaption>
        <div class="pg-plot"></div><div class="pg-table"></div></figure>
    </div>
    <div class="pg-grid">
      <section class="panel pg-leaks" id="pg-leaks"></section>
      <div class="pg-side">
        <section class="panel" id="pg-grades"></section>
        <section class="panel" id="pg-breakdown"></section>
        <section class="panel" id="pg-sessions"></section>
      </div>
    </div>` : `<div class="panel pg-empty"><p class="hint">No decisions ${state.range === "all" ? "" : `in the last ${RANGES.find(([id]) => id === state.range)[1]}`}${
      state.src === "all" ? "" : ` from ${esc(P.SOURCE_NAME[state.src])}`}${state.leak ? " in this situation" : ""}.
      ${state.range !== "all" ? `<button class="link" id="pg-all">Show all time</button>` : ""}</p></div>`}
    ${extras}`;
  body.querySelector("#pg-all")?.addEventListener("click", () => setRange("all"));
  body.querySelector("#pg-reviews")?.addEventListener("click", (e) => {
    const src = e.target.closest("[data-review]")?.dataset.review;
    if (src) state.onDrill?.({ review: src });
  });
  wireExtras();
  renderKpis(totals, win);
  if (!totals.n) return;
  renderCharts();
  renderLeaks(entries);
  renderGrades(totals);
  renderBreakdown(entries);
  renderSessions(entries);
  body.querySelectorAll("[data-table]").forEach((b) => {
    b.onclick = () => {
      const id = b.dataset.table;
      if (state.tables.has(id)) state.tables.delete(id);
      else state.tables.add(id);
      renderCharts();
    };
  });
}

function setRange(range) {
  state.range = range;
  savePrefs();
  render();
}

function renderFilters() {
  const el = state.root.querySelector("#pg-filters");
  const leakLabel = state.leak ? leakName(state.leak) : null;
  el.innerHTML = `
    <div class="tabs" id="pg-range">${RANGES.map(([id, name]) => `<button data-range="${id}" class="${id === state.range ? "active" : ""}">${name}</button>`).join("")}</div>
    <label class="pg-src">From <select id="pg-src">
      <option value="all">All drills</option>
      ${P.SOURCES.map(([id, name]) => `<option value="${id}">${esc(name)}</option>`).join("")}
    </select></label>
    ${leakLabel ? `<span class="pg-chip">Only <b>${esc(leakLabel)}</b><button class="x" id="pg-unleak" title="Every situation">×</button></span>` : ""}`;
  el.querySelector("#pg-range").onclick = (e) => {
    const r = e.target.closest("button")?.dataset.range;
    if (r) setRange(r);
  };
  const src = el.querySelector("#pg-src");
  src.value = state.src;
  src.onchange = () => {
    state.src = src.value;
    state.leak = null;
    savePrefs();
    render();
  };
  el.querySelector("#pg-unleak")?.addEventListener("click", () => {
    state.leak = null;
    render();
  });
}

function leakName(id) {
  const e = state.data.log.find((x) => P.hasSituation(x) && P.leakKey(x, typeName).id === id);
  return e ? P.leakKey(e, typeName).label : id;
}

// ---- Stat tiles ----------------------------------------------------------------------------

/** "+4 pts" style change against the window before, colored by whether it's an improvement. */
function delta(now, before, { unit, better, digits = 0, scale = 1 }) {
  if (now == null || before == null) return "";
  const d = (now - before) * scale;
  const shown = d.toFixed(digits);
  if (Math.abs(+shown) < 10 ** -digits / 2 || +shown === 0) return `<span class="pg-delta same">No change</span>`;
  const good = better === "up" ? d > 0 : d < 0;
  return `<span class="pg-delta ${good ? "up" : "down"}">${d > 0 ? "▲" : "▼"} ${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(digits)}${unit}</span>`;
}

function renderKpis(totals, win) {
  const el = state.root.querySelector("#pg-kpis");
  const r = P.rates(totals);
  let prev = null;
  if (win.prev) {
    const t = P.windowTotals(state.data.log, state.data.daily, { ...win.prev, src: state.src, leak: state.leak, name: typeName });
    if (t.n) prev = P.rates(t);
  }
  const vs = win.prev ? `vs the ${RANGES.find(([id]) => id === state.range)[1]} before` : "";
  const tile = (label, value, change) => `<div class="pg-tile"><span>${label}</span><b>${value}</b>${change ? `<small>${change} ${vs}</small>` : ""}</div>`;
  el.innerHTML = [
    tile("Decisions", totals.n.toLocaleString(), prev ? `<span class="pg-delta same">${prev.n.toLocaleString()}</span>` : ""),
    tile("Correct", r.acc == null ? "–" : pct(r.acc), prev && delta(r.acc, prev.acc, { unit: " pts", better: "up", scale: 100 })),
    tile("EV lost per decision", r.lossEach == null ? "–" : bbs(r.lossEach), prev && delta(r.lossEach, prev.lossEach, { unit: "bb", better: "down", digits: 2 })),
    tile("Of the pot lost per decision", r.lpEach == null ? "–" : `${r.lpEach.toFixed(1)}%`, prev && delta(r.lpEach, prev.lpEach, { unit: " pts", better: "down", digits: 1 })),
  ].join("");
}

// ---- Reviews ---------------------------------------------------------------------------------

/** The mistakes saved for review: what's due, what's coming and what's learned, per source. */
function reviewsHtml(win) {
  const { mistakes, learned } = R.loadReviews();
  const now = Date.now();
  const sum = R.summary(mistakes, learned, now);
  if (!sum.all.scheduled && !sum.all.learned) return "";
  const reviews = state.data.log.filter((e) => e.rv && e.t >= win.from && e.t <= win.to);
  const right = reviews.filter((e) => e.ok).length;
  const next = R.upcoming(mistakes, now)[0];
  const tile = (label, value, note) => `<div class="pg-tile"><span>${label}</span><b>${value}</b>${note ? `<small>${note}</small>` : ""}</div>`;
  const rows = P.SOURCES.filter(([id]) => sum[id]).map(([id, name]) => {
    const r = sum[id];
    return `<tr><td>${esc(name)}</td><td>${r.due}</td><td>${r.week}</td><td>${r.scheduled}</td><td>${r.learned}</td>
      <td>${r.due && state.onDrill ? `<button class="secondary" data-review="${id}">Review ${r.due}</button>` : ""}</td></tr>`;
  }).join("");
  const range = RANGES.find(([id]) => id === state.range)[1];
  return `<section class="panel pg-reviews" id="pg-reviews">
    <h3>Mistakes to review</h3>
    <div class="pg-kpis">
      ${tile("Due now", sum.all.due.toLocaleString(), sum.all.due ? "" : next ? `next one ${R.whenText(R.dueAt(next), now)}` : "")}
      ${tile("Due in the next 7 days", sum.all.week.toLocaleString(), "including the ones due now")}
      ${tile("Learned", sum.all.learned.toLocaleString(), `${sum.all.scheduled.toLocaleString()} still in the queue`)}
      ${tile("Reviews answered right", reviews.length ? pct(right / reviews.length) : "–",
        reviews.length ? `${right} of ${reviews.length}${state.range === "all" ? "" : `, last ${range}`}` : `no reviews${state.range === "all" ? "" : ` in the last ${range}`}`)}
    </div>
    <div class="scroll"><table class="combos pg-rvtable">
      <thead><tr><th>Source</th><th>Due now</th><th>Next 7 days</th><th>In the queue</th><th>Learned</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint">A decision you get wrong in the Drill comes back ${R.RELEARN_MINUTES} minutes later, then after
      ${R.DAYS.slice(0, -1).join(", ")} and ${R.DAYS.at(-1)} days while you keep answering it right, and then it's learned.
      A wrong answer starts it over.</p>
  </section>`;
}

// ---- Charts ----------------------------------------------------------------------------------

function bucketLabel(b, unit, long = false) {
  const d = new Date(b.start);
  if (unit === "month") return d.toLocaleDateString(undefined, { month: long ? "long" : "short", year: "numeric" });
  const day = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return unit === "week" ? (long ? `Week of ${day}` : day) : long ? d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) : day;
}

/** Up to 5 round tick values from 0 to at least `max`. */
function ticks(max) {
  if (!(max > 0)) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = [];
  for (let v = 0; v <= max + step * 0.999; v += step) out.push(+v.toFixed(6));
  return out;
}

function renderCharts() {
  const body = state.root.querySelector("#pg-body");
  if (!body) return;
  const { log, daily } = state.data;
  const win = window_();
  const unit = P.unitFor(win.from, win.to);
  const list = P.buckets(log, daily, { ...win, unit, src: state.src, leak: state.leak, name: typeName });
  const specs = {
    acc: { value: (b) => (b.n ? b.ok / b.n : null), fmt: pct, max: () => 1, kind: "line", tick: (v) => pct(v) },
    loss: { value: (b) => (b.n ? b.loss / b.n : null), fmt: (v) => bbs(v), max: (vals) => Math.max(0.05, ...vals), kind: "column", tick: (v) => `${+v.toFixed(2)}` },
  };
  body.querySelectorAll(".pg-chart").forEach((fig) => {
    const id = fig.dataset.chart;
    const spec = specs[id];
    const asTable = state.tables.has(id);
    fig.querySelector("[data-table]").textContent = asTable ? "Show the chart" : "Show as a table";
    const plot = fig.querySelector(".pg-plot");
    const table = fig.querySelector(".pg-table");
    plot.hidden = asTable;
    table.hidden = !asTable;
    if (asTable) {
      const rows = list.filter((b) => b.n);
      table.innerHTML = `<table class="combos pg-numbers"><thead><tr><th>${unit === "day" ? "Day" : unit === "week" ? "Week" : "Month"}</th>
        <th>Decisions</th><th>Correct</th><th>bb lost each</th><th>Of the pot</th></tr></thead><tbody>${rows.map((b) => `<tr>
        <td>${esc(bucketLabel(b, unit, true))}</td><td>${b.n}</td><td>${pct(b.ok / b.n)}</td><td>${(b.loss / b.n).toFixed(2)}</td>
        <td>${b.lpn ? `${(b.lp / b.lpn).toFixed(1)}%` : "–"}</td></tr>`).join("")}</tbody></table>`;
      return;
    }
    drawChart(plot, list, unit, spec);
  });
}

/** One series over time: a line (with markers) or columns, with a crosshair tooltip. */
function drawChart(el, list, unit, spec) {
  const width = Math.max(260, el.clientWidth || 520);
  const height = 190;
  const pad = { l: 40, r: 12, t: 10, b: 26 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const vals = list.map(spec.value);
  const present = vals.filter((v) => v != null);
  const yTicks = ticks(spec.max(present));
  const yMax = yTicks.at(-1);
  const n = list.length;
  const x = (i) => pad.l + (n === 1 ? w / 2 : (i + 0.5) * (w / n));
  const y = (v) => pad.t + h - (v / yMax) * h;
  const svg = [];
  svg.push(`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" tabindex="0" aria-label="${esc(
    `${present.length} ${unit}s with decisions`)}">`);
  for (const t of yTicks) {
    svg.push(`<line class="pg-grid" x1="${pad.l}" x2="${width - pad.r}" y1="${y(t)}" y2="${y(t)}"/>`);
    svg.push(`<text class="pg-tick" x="${pad.l - 6}" y="${y(t) + 4}" text-anchor="end">${spec.tick(t)}</text>`);
  }
  svg.push(`<line class="pg-axis" x1="${pad.l}" x2="${width - pad.r}" y1="${y(0)}" y2="${y(0)}"/>`);
  // X labels: as many as fit without touching, always the last one.
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(w / 64))));
  list.forEach((b, i) => {
    if ((n - 1 - i) % every !== 0) return;
    svg.push(`<text class="pg-tick" x="${x(i)}" y="${height - 8}" text-anchor="middle">${esc(bucketLabel(b, unit))}</text>`);
  });
  if (spec.kind === "column") {
    const bw = Math.max(3, Math.min(24, w / n - 2));
    vals.forEach((v, i) => {
      if (v == null) return;
      const top = y(v);
      const bottom = y(0);
      const r = Math.min(4, bw / 2, bottom - top);
      const x0 = x(i) - bw / 2;
      // Rounded at the data end, square at the baseline.
      svg.push(`<path class="pg-col" data-i="${i}" d="M${x0},${bottom} L${x0},${top + r} Q${x0},${top} ${x0 + r},${top} L${x0 + bw - r},${top} Q${x0 + bw},${top} ${x0 + bw},${top + r} L${x0 + bw},${bottom} Z"/>`);
    });
  } else {
    const pts = vals.map((v, i) => (v == null ? null : [x(i), y(v)])).filter(Boolean);
    if (pts.length > 1) svg.push(`<path class="pg-line" d="M${pts.map((p) => p.join(",")).join(" L")}"/>`);
    vals.forEach((v, i) => {
      if (v != null) svg.push(`<circle class="pg-dot" cx="${x(i)}" cy="${y(v)}" r="4"/>`);
    });
  }
  svg.push(`<line class="pg-cross" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + h}" visibility="hidden"/>`);
  svg.push(`<rect class="pg-hit" x="${pad.l}" y="0" width="${w}" height="${height}" fill="transparent"/>`);
  svg.push(`</svg>`);
  el.innerHTML = `${svg.join("")}<div class="pg-tip" hidden></div>`;
  const svgEl = el.querySelector("svg");
  const tip = el.querySelector(".pg-tip");
  const cross = el.querySelector(".pg-cross");
  let focus = -1;
  const show = (i) => {
    if (i < 0 || i >= n) return;
    focus = i;
    const b = list[i];
    const v = vals[i];
    cross.setAttribute("x1", x(i));
    cross.setAttribute("x2", x(i));
    cross.setAttribute("visibility", "visible");
    el.querySelectorAll(".pg-col").forEach((c) => c.classList.toggle("hover", +c.dataset.i === i));
    tip.hidden = false;
    // Values lead, the label follows; tooltip text is set as text, not HTML.
    tip.replaceChildren();
    const strong = document.createElement("b");
    strong.textContent = v == null ? "No decisions" : spec.fmt(v);
    const when = document.createElement("span");
    when.textContent = bucketLabel(b, unit, true);
    const count = document.createElement("small");
    count.textContent = b.n ? `${b.n} decision${b.n === 1 ? "" : "s"}` : "";
    tip.append(strong, when, count);
    const left = Math.min(Math.max(0, x(i) + 10), width - 150);
    tip.style.left = `${left}px`;
    tip.style.top = `${pad.t}px`;
  };
  const hide = () => {
    cross.setAttribute("visibility", "hidden");
    tip.hidden = true;
    el.querySelectorAll(".pg-col.hover").forEach((c) => c.classList.remove("hover"));
  };
  const nearest = (evt) => {
    const box = svgEl.getBoundingClientRect();
    const px = ((evt.clientX - box.left) / box.width) * width;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    return best;
  };
  svgEl.addEventListener("pointermove", (e) => show(nearest(e)));
  svgEl.addEventListener("pointerleave", hide);
  svgEl.addEventListener("focus", () => show(focus >= 0 ? focus : vals.findLastIndex((v) => v != null)));
  svgEl.addEventListener("blur", hide);
  svgEl.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") show(Math.max(0, focus - 1));
    else if (e.key === "ArrowRight") show(Math.min(n - 1, focus + 1));
  });
}

// ---- Situations ----------------------------------------------------------------------------

function trendHtml(t) {
  if (t.kind === "few") return `<span class="pg-trend few">Too few yet</span>`;
  const pts = Math.round(t.delta * 100);
  if (t.kind === "better") return `<span class="pg-trend up" title="Accuracy in your later decisions here against your earlier ones">▲ Better, +${pts} pts</span>`;
  if (t.kind === "worse") return `<span class="pg-trend down" title="Accuracy in your later decisions here against your earlier ones">▼ Worse, −${Math.abs(pts)} pts</span>`;
  return `<span class="pg-trend same" title="Accuracy in your later decisions here against your earlier ones">Steady</span>`;
}

function renderLeaks(entries) {
  const el = state.root.querySelector("#pg-leaks");
  const rows = P.leakTable(entries, typeName);
  const total = rows.reduce((s, r) => s + r.loss, 0) || 1;
  if (!rows.length) {
    el.innerHTML = `<h3>Where you lose the most</h3><p class="hint">No situations to show.</p>`;
    return;
  }
  el.innerHTML = `
    <h3>Where you lose the most</h3>
    <p class="hint">Every situation you drilled, by the EV it cost you in total. Click one to see only it above; Trend compares your
      later decisions there with your earlier ones.</p>
    <div class="scroll"><table class="combos pg-leaktable">
      <thead><tr><th>Situation</th><th>Decisions</th><th>Correct</th><th>bb lost each</th><th>bb lost</th><th>Trend</th><th></th></tr></thead>
      <tbody>${rows.map((r) => {
        const open = state.open.has(r.id);
        const sub = open ? r.spots.map((s) => `<tr class="pg-spot"><td>${esc(s.label)}</td><td>${s.n}</td><td>${pct(s.ok / s.n)}</td>
          <td>${(s.loss / s.n).toFixed(2)}</td><td>${s.loss.toFixed(1)}</td><td></td><td></td></tr>`).join("") : "";
        return `<tr class="pg-sit ${state.leak === r.id ? "chosen" : ""}" data-leak="${esc(r.id)}">
          <td><button class="pg-open" data-open="${esc(r.id)}" aria-expanded="${open}" title="${open ? "Hide" : "Show"} the spots">${open ? "▾" : "▸"}</button>${esc(r.label)}
            <div class="pg-share"><span style="width:${(r.loss / total) * 100}%"></span></div></td>
          <td>${r.n}</td><td>${pct(r.ok / r.n)}</td><td>${(r.loss / r.n).toFixed(2)}</td><td>${r.loss.toFixed(1)}</td>
          <td>${trendHtml(r.trend)}</td>
          <td>${state.onDrill ? `<button class="secondary pg-drill" data-drill="${esc(r.id)}">Drill</button>` : ""}</td></tr>${sub}`;
      }).join("")}</tbody></table></div>`;
  el.querySelector("tbody").onclick = (e) => {
    const drill = e.target.closest("[data-drill]")?.dataset.drill;
    if (drill) return state.onDrill({ leak: drill });
    const open = e.target.closest("[data-open]")?.dataset.open;
    if (open) {
      if (state.open.has(open)) state.open.delete(open);
      else state.open.add(open);
      return renderLeaks(entries);
    }
    const id = e.target.closest("tr.pg-sit")?.dataset.leak;
    if (!id) return;
    state.leak = state.leak === id ? null : id;
    render();
  };
}

// ---- Grades, streets, seats, sessions ------------------------------------------------------

function renderGrades(t) {
  const el = state.root.querySelector("#pg-grades");
  if (!t.graded) {
    el.innerHTML = `<h3>Grades</h3><p class="hint">Grades are kept for new decisions.</p>`;
    return;
  }
  const parts = t.grades.map((n, i) => ({ n, i, share: n / t.graded })).filter((p) => p.n);
  el.innerHTML = `
    <h3>Grades</h3>
    <div class="pg-seg" role="img" aria-label="${esc(parts.map((p) => `${P.GRADES[p.i]} ${pct(p.share)}`).join(", "))}">
      ${parts.map((p) => `<span style="flex:${p.n};background:${GRADE_COLORS[p.i]}" title="${P.GRADES[p.i]}: ${p.n} (${pct(p.share)})"
        class="${p.i === 1 ? "dark" : ""}">${p.share >= 0.09 ? pct(p.share) : ""}</span>`).join("")}
    </div>
    <ul class="pg-legend">${t.grades.map((n, i) => `<li><i style="background:${GRADE_COLORS[i]}"></i>${P.GRADES[i]} <b>${n}</b></li>`).join("")}</ul>
    ${t.graded < t.n ? `<p class="meta">${t.n - t.graded} older decisions have no grade saved.</p>` : ""}`;
}

function breakdownTable(rows, label) {
  if (!rows.length) return "";
  const most = Math.max(1e-9, ...rows.map((r) => r.loss / r.n));
  return `<table class="combos pg-numbers pg-break"><thead><tr><th>${label}</th><th>Decisions</th><th>Correct</th><th>bb lost each</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${esc(r.key[0].toUpperCase() + r.key.slice(1))}</td><td>${r.n}</td><td>${pct(r.ok / r.n)}</td>
      <td><span class="pg-meter"><span style="width:${((r.loss / r.n) / most) * 100}%"></span></span>${(r.loss / r.n).toFixed(2)}</td></tr>`).join("")}</tbody></table>`;
}

function renderBreakdown(entries) {
  const el = state.root.querySelector("#pg-breakdown");
  el.innerHTML = `<h3>By street and seat</h3>
    ${breakdownTable(P.breakdown(entries, "street"), "Street")}
    ${breakdownTable(P.breakdown(entries, "seat"), "Seat")}`;
}

function whenText(t) {
  const d = new Date(t);
  const today = P.dayStart(Date.now());
  const day = P.dayStart(t);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (day === today) return `Today, ${time}`;
  if (day === today - 86400000) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

function renderSessions(entries) {
  const el = state.root.querySelector("#pg-sessions");
  const list = P.sessions(entries).slice(0, 8);
  el.innerHTML = `<h3>Recent sessions</h3>
    ${list.length ? `<ol class="pg-sessionlist">${list.map((s) => {
      const mins = Math.max(1, Math.round((s.end - s.start) / 60000));
      return `<li><div><b>${esc(whenText(s.start))}</b><span>${s.n} decision${s.n === 1 ? "" : "s"} · ${pct(s.ok / s.n)} correct</span></div>
        <small>${mins} min · ${(s.loss / s.n).toFixed(2)}bb lost each · ${[...s.srcs].map((x) => esc(P.SOURCE_NAME[x] || x)).join(", ")}</small></li>`;
    }).join("")}</ol>` : `<p class="hint">No sessions in this window.</p>`}`;
}
