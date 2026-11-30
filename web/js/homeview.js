// The Home tab: today's study from your plan, your costliest leak, the Daily quiz, mistakes due
// for review, your week in the Drill, a live session if one's running, and every tab by group.
//
// Home is the first screen, so it reads what it shows straight from storage (plan.js, review.js,
// quizlog.js, home.js) rather than loading the other tabs' code.

import * as H from "./home.js";
import * as P from "./progress.js";
import * as PL from "./plan.js";
import * as R from "./review.js";
import * as QL from "./quizlog.js";
import { GROUPS, VIEWS } from "./nav.js";
import { profileById } from "./profiles.js";

const ui = { root: null, hooks: {}, hands: [], handCount: 0, handsLoaded: false };

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
const typeName = (id) => profileById(id)?.name || id;
const timeText = (t) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const dayText = (t) => new Date(t).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

export async function initHome(root, hooks = {}) {
  ui.root = root;
  ui.hooks = hooks;
  await refreshHome();
}

/** Reads your plan, Drill log, reviews and hands again, and redraws. */
export async function refreshHome() {
  if (!ui.root) return;
  render();
  // Your hands are graded against the preflop charts when they're read, which takes a moment the
  // first time: draw without them, then again once they're in.
  const hands = await loadHandEntries();
  if (hands) {
    Object.assign(ui, hands, { handsLoaded: true });
    render();
  }
}

async function loadHandEntries() {
  try {
    const store = await import("./handstore.js");
    const handCount = await store.countHands();
    if (!handCount) return { hands: [], handCount: 0 };
    const [D, Hd] = await Promise.all([import("./handdata.js"), import("./hands.js")]);
    return { hands: Hd.decisionEntries(await D.loadRows()), handCount };
  } catch {
    return null;
  }
}

function model() {
  return H.homeModel({
    drill: P.loadDrillData(),
    planStore: PL.loadPlanStore(),
    reviews: R.loadReviews(),
    hands: ui.hands,
    handCount: ui.handCount,
    live: H.loadLiveSession(),
    name: typeName,
  });
}

function render() {
  const m = model();
  const now = Date.now();
  ui.root.innerHTML = `<div class="home">
      <div class="home-head">
        <h2>${H.greeting(now)}</h2>
        <p class="meta">${dayText(now)}${m.streak ? ` · ${m.streak} day${m.streak === 1 ? "" : "s"} in a row in the Drill` : ""}</p>
      </div>
      ${m.live ? liveHtml(m.live) : ""}
      <div class="home-grid">
        <section class="panel home-today">${todayHtml(m)}</section>
        <section class="panel home-leak">${leakHtml(m)}</section>
      </div>
      <section class="panel home-quiz">${quizHtml()}</section>
      <div class="pg-kpis home-kpis">${kpisHtml(m)}</div>
      <section class="home-all">
        <h3>Everything in PokerTrainer</h3>
        <div class="home-groups">${GROUPS.filter((g) => g.id !== "home").map(groupHtml).join("")}</div>
      </section>
    </div>`;
  ui.root.querySelector(".home").onclick = (e) => {
    const b = e.target.closest("[data-go], [data-drill], [data-review], [data-task]");
    if (!b) return;
    const h = ui.hooks;
    if (b.dataset.go) return h.onShow?.(b.dataset.go);
    if (b.dataset.drill) return h.onDrill?.({ leak: b.dataset.drill });
    if (b.dataset.review) return h.onDrill?.({ review: b.dataset.review });
    if (b.dataset.task) return startTask(m, b.dataset.task);
  };
}

function startTask(m, id) {
  const t = m.today.tasks?.find((x) => x.task.id === id)?.task;
  if (!t) return;
  const h = ui.hooks;
  if (t.kind === "drill") return h.onDrill?.({ leak: t.leak });
  if (t.kind === "review") return h.onDrill?.({ review: m.reviewSource });
  if (t.kind === "study") return h.onShow?.(t.view);
  return h.onShow?.("plan");
}

// ---- Cards -----------------------------------------------------------------------------------------

function liveHtml(live) {
  const where = live.venue ? ` at ${esc(live.venue)}` : "";
  return `<section class="panel home-live">
      <span><b>Live session running${where}</b> <span class="meta">since ${timeText(live.since)}</span></span>
      <button class="primary" data-go="live">Open it</button>
    </section>`;
}

function todayHtml(m) {
  const t = m.today;
  const head = `<h3>Today's study</h3>`;
  if (t.kind === "none") {
    return `${head}<p>A study plan picks the situations that cost you the most and gives each study day drills on them.</p>
      <button class="primary" data-go="plan">Make my study plan</button>`;
  }
  if (t.kind === "over") {
    return `${head}<p>Your plan's week is over. See how each situation went and make next week's plan.</p>
      <button class="primary" data-go="plan">Open the plan</button>`;
  }
  if (t.kind === "rest") {
    const next = t.next ? ` Next study day: ${new Date(t.next).toLocaleDateString(undefined, { weekday: "long" })}.` : "";
    return `${head}<p>Rest day in your plan.${next}</p>
      ${m.due ? `<p>You have ${m.due} mistake${m.due === 1 ? "" : "s"} due for review if you want a few minutes anyway.</p>` : ""}
      <button class="secondary" data-go="plan">Open the plan</button>`;
  }
  return `${head}${t.done ? `<p class="home-done">All done for today.</p>` : ""}
    <ul class="sp-tasks home-tasks">${t.tasks.map(({ task, progress }) => taskHtml(task, progress, m)).join("")}</ul>
    <p class="hint"><button class="link" data-go="plan">The whole week</button></p>`;
}

function taskHtml(task, p, m) {
  const label = task.leak ? esc(PL.leakLabel(task.leak, typeName)) : "";
  let text;
  let button = "";
  if (task.kind === "drill") {
    text = `Drill <b>${label}</b>`;
    button = "Drill it";
  } else if (task.kind === "review") {
    text = `Review your saved mistakes${m.due ? "" : " (none due right now)"}`;
    button = m.due ? "Review" : "";
  } else if (task.kind === "study") {
    text = `Read up on <b>${label}</b>`;
    button = `Open ${esc(VIEWS[task.view]?.name || task.view)}`;
  } else {
    text = "Check your progress this week";
    button = "See the check";
  }
  const counted = task.kind === "drill" || task.kind === "review";
  const bar = counted ? `<div class="mini sp-bar"><span style="width:${Math.min(100, (p.count / Math.max(1, p.target)) * 100)}%"></span></div><small class="meta">${Math.min(p.count, p.target)} / ${p.target}</small>` : "";
  return `<li class="${p.done ? "done" : ""}">
    <span class="home-check">${p.done ? "✓" : ""}</span>
    <span class="sp-task">${text}${bar}</span>
    ${button && !p.done ? `<button class="secondary" data-task="${task.id}">${button}</button>` : ""}
  </li>`;
}

function leakHtml(m) {
  const l = m.leak;
  const from = !ui.handsLoaded && !l.starter ? `<p class="hint">Reading your imported hands…</p>` : "";
  if (l.starter) {
    return `<h3>Where to start</h3>
      <p><b>${esc(l.label)}</b></p>
      <p class="meta">${esc(l.reason)} There isn't enough of your own play yet to find your leaks: drill a few hands or import your hand histories.</p>
      <div class="home-buttons">
        <button class="primary" data-drill="${esc(l.id)}">Drill it</button>
        <button class="secondary" data-go="hands">Import hands</button>
      </div>`;
  }
  return `<h3>Your top leak</h3>
    <p><b>${esc(l.label)}</b></p>
    <p class="meta">${esc(l.reason)}</p>
    ${from}
    <div class="home-buttons">
      <button class="primary" data-drill="${esc(l.id)}">Drill it</button>
      <button class="secondary" data-go="${esc(l.study.view)}">Read up in ${esc(VIEWS[l.study.view]?.name || l.study.view)}</button>
      <button class="link" data-go="exploits">All your leaks</button>
    </div>`;
}

function quizHtml() {
  const st = QL.quizStatus(QL.loadQuiz());
  const days = st.streak ? ` <span class="meta">· ${st.streak} day${st.streak === 1 ? "" : "s"} in a row${st.best > st.streak ? `, best ${st.best}` : ""}</span>` : "";
  let text = "Five spots where the solver plays a hand unlike most hands like it. Can you find its play?";
  let button = `<button class="primary" data-go="quiz">Start today's quiz</button>`;
  if (st.done) {
    text = `Done for today: <b>${st.right} of ${st.total - st.skipped}</b> right. New puzzles tomorrow.`;
    button = `<button class="secondary" data-go="quiz">See today's puzzles</button>`;
  } else if (st.started) {
    text = `<b>${st.answered} of ${st.total}</b> answered, ${st.right} right so far.`;
    button = `<button class="primary" data-go="quiz">Continue</button>`;
  }
  return `<div><h3>Daily quiz${days}</h3><p>${text}</p></div>${button}`;
}

function kpisHtml(m) {
  const w = m.week;
  const change = w.acc != null && w.prev.acc != null && w.prev.n >= 10 ? Math.round((w.acc - w.prev.acc) * 100) : null;
  const changeText = change == null ? "" : change > 0 ? ` · up ${change} points` : change < 0 ? ` · down ${-change} points` : " · same as the week before";
  return `
    <button class="pg-tile home-tile" data-go="progress"><span>Drill, last 7 days</span><b>${w.n}</b><small>decisions${w.n ? `, ${pct(w.acc)} correct${changeText}` : ""}</small></button>
    <button class="pg-tile home-tile" ${m.due ? `data-review="${m.reviewSource}"` : `data-go="progress"`}><span>Mistakes due</span><b>${m.due}</b><small>${m.due ? "tap to review them now" : "none waiting for review"}</small></button>
    <button class="pg-tile home-tile" data-go="hands"><span>Your hands</span><b>${ui.handsLoaded ? m.handCount : "…"}</b><small>${m.handCount ? "imported and graded" : "import your hand histories"}</small></button>
    <button class="pg-tile home-tile" data-go="live"><span>At the table?</span><b class="home-tile-text">Live</b><small>log a live session from your phone</small></button>`;
}

function groupHtml(g) {
  return `<div class="panel home-group">
      <h4>${esc(g.label)} <small class="meta">${esc(g.desc || "")}</small></h4>
      <ul>${g.views.map((v) => `<li><button class="link" data-go="${v}">${esc(VIEWS[v].name)}</button> <span class="meta">${esc(VIEWS[v].desc)}</span></li>`).join("")}</ul>
    </div>`;
}
