// The Plan tab: your week of study (plan.js), what's done, and the progress check.

import * as PL from "./plan.js";
import * as P from "./progress.js";
import * as R from "./review.js";
import * as H from "./hands.js";
import { profileById } from "./profiles.js";

const ui = { root: null, hooks: {}, store: null, drill: [], hands: [], reviews: { mistakes: [], learned: {} }, preview: null };

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const bbEach = (x) => (x == null ? "–" : `${x.toFixed(2)}bb`);
const typeName = (id) => profileById(id)?.name || id;
const dateText = (t, opts = { weekday: "short", day: "numeric", month: "short" }) => new Date(t).toLocaleDateString(undefined, opts);

export async function initPlan(root, hooks = {}) {
  ui.root = root;
  ui.hooks = hooks;
  root.innerHTML = `<div class="planpage">
      <aside class="panel" id="sp-aside"></aside>
      <div class="sp-main" id="sp-main"><p class="hint">Loading your results…</p></div>
    </div>`;
  await refreshPlan();
}

/** Reads the Drill's log, your hands and your reviews again, and redraws. */
export async function refreshPlan() {
  if (!ui.root) return;
  ui.store = PL.loadPlanStore();
  ui.drill = P.loadDrillData().log;
  ui.reviews = R.loadReviews();
  ui.hands = await loadHandEntries();
  render();
}

async function loadHandEntries() {
  try {
    const D = await import("./handdata.js");
    return H.decisionEntries(await D.loadRows());
  } catch {
    return [];
  }
}

function save() {
  PL.savePlanStore(ui.store);
}

function render() {
  renderAside();
  const plan = ui.store.plan;
  if (!plan) return renderIntro();
  renderPlan(plan);
}

// ---- Settings and history ------------------------------------------------------------------------

function renderAside() {
  const el = ui.root.querySelector("#sp-aside");
  const s = ui.store.settings;
  el.innerHTML = `
    <h3>Your study week</h3>
    <label>Days you study</label>
    <div class="sp-days">${PL.WEEKDAYS.map((d, i) => `<label class="sp-day"><input type="checkbox" data-day="${i}" ${s.days[i] ? "checked" : ""}>${d}</label>`).join("")}</div>
    <label>Time a day <select id="sp-minutes">${[15, 20, 30, 45, 60, 90].map((m) => `<option value="${m}">${m} minutes</option>`).join("")}</select></label>
    <label>Situations to work on <select id="sp-focus">${[1, 2, 3, 4].map((n) => `<option value="${n}">${n}</option>`).join("")}</select></label>
    <p class="hint">About ${s.minutes * PL.PACE} decisions a study day, at ${PL.PACE} a minute. Changes apply to the next plan you make.</p>
    <button class="${ui.store.plan ? "secondary" : "primary"}" id="sp-new">${ui.store.plan ? "Start a new plan now" : "Make my plan"}</button>
    ${historyHtml()}`;
  el.querySelectorAll("[data-day]").forEach((b) => {
    b.onchange = () => {
      s.days[+b.dataset.day] = b.checked;
      if (!s.days.some(Boolean)) {
        s.days[+b.dataset.day] = true;
        b.checked = true;
      }
      save();
      renderAside();
      if (!ui.store.plan) renderIntro();
    };
  });
  const minutes = el.querySelector("#sp-minutes");
  minutes.value = String(s.minutes);
  minutes.onchange = () => {
    s.minutes = +minutes.value;
    save();
    renderAside();
  };
  const focus = el.querySelector("#sp-focus");
  focus.value = String(s.focus);
  focus.onchange = () => {
    s.focus = +focus.value;
    save();
    if (!ui.store.plan) renderIntro();
  };
  el.querySelector("#sp-new").onclick = () => newPlan();
}

function historyHtml() {
  const list = ui.store.history;
  if (!list.length) return "";
  return `<h3 class="statshead">Past weeks</h3>
    <ol class="history sp-history">${list.map((w) => {
      const learned = w.focus.filter((f) => f.verdict === "learned" || f.verdict === "better").length;
      const cls = w.target && w.decisions / w.target >= 0.8 ? "good" : w.decisions / Math.max(1, w.target) >= 0.4 ? "ok" : "bad";
      return `<li class="${cls}"><b>${dateText(w.start, { day: "numeric", month: "short" })} to ${dateText(w.end - PL.DAY, { day: "numeric", month: "short" })}</b>
        <span class="meta">${w.decisions} of ${w.target} decisions · ${w.daysDone} of ${w.studyDays} days done</span>
        <span class="meta">${w.focus.map((f) => `${esc(f.label)}: ${PL.VERDICTS[f.verdict][0].toLowerCase()}`).join("; ")}${learned ? "" : ""}</span></li>`;
    }).join("")}</ol>`;
}

// ---- No plan yet -------------------------------------------------------------------------------------

function renderIntro() {
  const main = ui.root.querySelector("#sp-main");
  const s = ui.store.settings;
  const cands = PL.candidates({ drill: ui.drill, hands: ui.hands, name: typeName });
  const focus = PL.pickFocus(cands, { count: s.focus, name: typeName });
  const own = focus.filter((f) => !f.starter).length;
  main.innerHTML = `
    <section class="panel">
      <h3>A study plan from your leaks</h3>
      <p>Each week the plan picks the situations that cost you the most, gives every study day drills on them and the mistakes due for review,
        counts what you do in the Drill, and at the end of the week checks whether each one got better.</p>
      <p class="hint">${own ? `Picked from ${ui.hands.length ? "your imported hands and " : ""}your Drill results.` : "There isn't enough of your own play yet, so this week starts with core spots of 6-max cash games."}
        ${own < focus.length && own ? " Core spots fill the rest." : ""} Import hands in the Hands tab to base it on how you really play.</p>
    </section>
    <section class="panel">
      <h3>This week you'd work on</h3>
      ${focusList(focus)}
      <button class="primary" id="sp-make">Make my plan</button>
    </section>`;
  main.querySelector("#sp-make").onclick = () => newPlan();
}

function focusList(focus, check = null) {
  return `<ol class="sp-focus">${focus.map((f, i) => {
    const c = check?.[i];
    return `<li><b>${esc(f.label)}</b>${f.starter ? ` <span class="tag">core spot</span>` : f.carried ? ` <span class="tag">from last week</span>` : ""}
      <span class="meta">${esc(f.reason)}</span>${c ? checkLine(c) : ""}</li>`;
  }).join("")}</ol>`;
}

// ---- The plan ------------------------------------------------------------------------------------------

function newPlan({ focus = null } = {}) {
  const now = Date.now();
  const old = ui.store.plan;
  if (old) {
    const check = PL.checkPlan(old, ui.drill, ui.hands, typeName, now);
    const prog = PL.weekProgress(old, ui.drill, typeName, now);
    ui.store.history.unshift(PL.weekRecord(old, check, prog));
    ui.store.history = ui.store.history.slice(0, 12);
  }
  const s = ui.store.settings;
  const cands = PL.candidates({ drill: ui.drill, hands: ui.hands, now, name: typeName });
  if (!focus) {
    focus = old
      ? PL.nextFocus(old, PL.checkPlan(old, ui.drill, ui.hands, typeName, now), cands, { count: s.focus, name: typeName })
      : PL.pickFocus(cands, { count: s.focus, name: typeName });
  }
  const due = R.forecast(ui.reviews.mistakes, now, 7);
  ui.store.plan = PL.makePlan({ focus, settings: s, due, now, drill: ui.drill, name: typeName });
  save();
  render();
}

function renderPlan(plan) {
  const now = Date.now();
  const main = ui.root.querySelector("#sp-main");
  const prog = PL.weekProgress(plan, ui.drill, typeName, now);
  const check = PL.checkPlan(plan, ui.drill, ui.hands, typeName, now);
  const over = now >= plan.end;
  const dueNow = R.due(ui.reviews.mistakes, now).length;
  main.innerHTML = `
    ${over ? `<section class="panel sp-over"><h3>This plan's week is over</h3>
      <p>See how each situation went below, then make next week's plan: what you learned leaves it, the rest stays, and your costliest new leaks join.</p>
      <button class="primary" id="sp-next">Make next week's plan</button></section>` : ""}
    <div class="pg-kpis">
      <div class="pg-tile"><span>This week</span><b>${dateText(plan.start, { day: "numeric", month: "short" })} to ${dateText(plan.end - PL.DAY, { day: "numeric", month: "short" })}</b>
        <small>${over ? "over" : `${Math.ceil((plan.end - now) / PL.DAY)} day${Math.ceil((plan.end - now) / PL.DAY) === 1 ? "" : "s"} left`}</small></div>
      <div class="pg-tile"><span>Decisions</span><b>${prog.decisions} <small>of ${prog.target}</small></b><small>drills and reviews planned</small></div>
      <div class="pg-tile"><span>Study days done</span><b>${prog.daysDone} <small>of ${prog.studyDays}</small></b><small>${prog.done} of ${prog.tasks} tasks</small></div>
      <div class="pg-tile"><span>Mistakes due</span><b>${dueNow}</b><small>saved for review in the Drill</small></div>
    </div>
    <section class="panel">
      <h3>Working on</h3>
      ${focusList(plan.focus, check)}
    </section>
    <section class="panel">
      <h3>Day by day</h3>
      <div class="sp-week">${plan.days.map((d, i) => dayHtml(plan, d, i, now, dueNow)).join("")}</div>
    </section>
    <section class="panel" id="sp-check">
      <h3>Progress check</h3>
      <p class="hint">Your Drill results in each situation since ${dateText(plan.start)}, against the 30 days before the plan.
        ${over ? "" : "It's counted as you go; the last study day asks you to look at it."}</p>
      ${checkTable(check)}
    </section>`;
  main.querySelector("#sp-next")?.addEventListener("click", () => newPlan());
  main.querySelector(".sp-week").onclick = (e) => {
    const b = e.target.closest("button[data-task]");
    if (b) return startTask(plan, b.dataset.task, b.dataset.do);
    const tick = e.target.closest("input[data-tick]");
    if (tick) {
      plan.ticks[tick.dataset.tick] = tick.checked;
      save();
      renderPlan(plan);
    }
  };
}

function taskOf(plan, id) {
  for (const day of plan.days) for (const t of day.tasks) if (t.id === id) return { day, task: t };
  return null;
}

function startTask(plan, id, action) {
  const found = taskOf(plan, id);
  if (!found) return;
  const { task } = found;
  const h = ui.hooks;
  if (task.kind === "drill") return h.onDrill?.({ leak: task.leak });
  if (task.kind === "review") {
    const s = R.summary(ui.reviews.mistakes, ui.reviews.learned, Date.now());
    const src = P.SOURCES.map(([k]) => k).filter((k) => s[k]?.due).sort((a, b) => s[b].due - s[a].due)[0] || P.SOURCES[0][0];
    return h.onDrill?.({ review: src });
  }
  if (task.kind === "study") return h.onShow?.(task.view);
  if (task.kind === "check") {
    plan.ticks[id] = true;
    save();
    renderPlan(plan);
    ui.root.querySelector("#sp-check")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  return action;
}

const VIEW_NAME = { pfsolver: "Preflop solver", simplify: "Simplify", study: "Study", solver: "Postflop solver", reports: "Reports" };

function taskHtml(plan, day, task, { today, past, dueNow }) {
  const p = PL.taskProgress(plan, day, task, ui.drill, typeName);
  const label = task.leak ? esc(PL.leakLabel(task.leak, typeName)) : "";
  let text;
  let button = "";
  if (task.kind === "drill") {
    text = `Drill <b>${label}</b>: ${task.target} decisions`;
    button = "Drill it";
  } else if (task.kind === "review") {
    text = `Review your saved mistakes: ${task.target}${today && !dueNow ? " (none are due right now)" : ""}`;
    button = dueNow ? "Review" : "";
  } else if (task.kind === "study") {
    text = `Read up on <b>${label}</b>. ${esc(task.text)}`;
    button = `Open ${VIEW_NAME[task.view] || task.view}`;
  } else {
    text = "Check your progress: has each situation got better this week?";
    button = "See the check";
  }
  const counted = task.kind === "drill" || task.kind === "review";
  const bar = counted ? `<div class="mini sp-bar"><span style="width:${Math.min(100, (p.count / Math.max(1, p.target)) * 100)}%"></span></div><small class="meta">${Math.min(p.count, p.target)} / ${p.target}</small>` : "";
  return `<li class="${p.done ? "done" : past ? "missed" : ""}">
    <input type="checkbox" data-tick="${task.id}" ${p.done ? "checked" : ""} title="${counted ? "Counted from the Drill; tick it to mark it done anyway" : "Tick when done"}">
    <span class="sp-task">${text}${bar}</span>
    ${button && !past ? `<button class="secondary" data-task="${task.id}">${button}</button>` : ""}
  </li>`;
}

function dayHtml(plan, day, i, now, dueNow) {
  const today = now >= day.t && now < day.t + PL.DAY;
  const past = now >= day.t + PL.DAY;
  const name = today ? "Today" : dateText(day.t);
  if (day.rest) return `<div class="sp-dayrow rest"><h4>${name}</h4><p class="meta">Rest day.</p></div>`;
  return `<div class="sp-dayrow ${today ? "today" : ""} ${past ? "past" : ""}">
    <h4>${name}${today ? ` <small>${dateText(day.t)}</small>` : ""}</h4>
    <ul class="sp-tasks">${day.tasks.map((t) => taskHtml(plan, day, t, { today, past, dueNow })).join("")}</ul>
  </div>`;
}

function checkLine(c) {
  const [title] = PL.VERDICTS[c.verdict];
  return `<span class="sp-verdict ${c.verdict}">${title}: ${c.now.n} decision${c.now.n === 1 ? "" : "s"} this week${c.now.n ? `, ${pct(c.now.acc)} correct` : ""}${
    c.base.n ? ` (${pct(c.base.acc)} before)` : ""}</span>`;
}

function checkTable(check) {
  return `<table class="combos sp-checktable">
    <thead><tr><th>Situation</th><th>Before</th><th>This week</th>${check.some((c) => c.table) ? "<th>Your hands</th>" : ""}<th>Verdict</th></tr></thead>
    <tbody>${check.map((c) => {
      const cell = (s) => (s?.n ? `${pct(s.acc)} correct<br><small class="meta">${bbEach(s.lossEach)} lost a decision · ${s.n}</small>` : `<small class="meta">no decisions</small>`);
      const [title, advice] = PL.VERDICTS[c.verdict];
      return `<tr><td>${esc(c.label)}</td><td>${cell(c.base)}</td><td>${cell(c.now)}</td>${check.some((x) => x.table) ? `<td>${cell(c.table)}</td>` : ""}
        <td><b class="sp-verdict ${c.verdict}">${title}</b><br><small class="meta">${advice}</small></td></tr>`;
    }).join("")}</tbody>
  </table>`;
}
