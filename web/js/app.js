import { initStudy, openInStudy } from "./study.js";
import { initDrill, openDrill, refreshDrill } from "./drill.js";
import { initExplorer } from "./explorerview.js";
import { initMultiway, prefillMultiway } from "./multiway.js";
import { initReports } from "./reports.js";
import { initSolver, prefillSolver, openSolverAt, refreshSolver, solveSpotAt } from "./solver.js";
import { initPreflopSolver, openPreflopAt } from "./pfsolver.js";
import { initSimplify } from "./simplifyview.js";
import { initProgress, refreshProgress, addProgressPanel } from "./progressview.js";
import { initHands, refreshHands, openHand, handsProgressPanel } from "./handsview.js";
import { initBankroll, refreshBankroll } from "./bankrollview.js";
import { initVariance, refreshVariance } from "./varianceview.js";
import { initOpponents, refreshOpponents } from "./opponentsview.js";
import { initPlay } from "./playview.js";
import { initPlan, refreshPlan } from "./planview.js";
import { initSheets } from "./cheatsheetview.js";
import { initRangeBuilder } from "./rangebuilderview.js";
import { initDepths } from "./depthview.js";
import { initExploits, refreshExploits } from "./exploitview.js";
import { initLive, refreshLive } from "./liveview.js";
import { initHome, refreshHome } from "./homeview.js";
import { GROUPS, VIEWS, HOME, groupOf, groupTarget, startView, titleOf, viewFromHash } from "./nav.js";

// ---- The header and the views, from nav.js -------------------------------------------------------

const groupNav = document.getElementById("groups");
const tabNav = document.getElementById("tabs");
const main = document.querySelector("main");

const views = {};
for (const id of Object.keys(VIEWS)) {
  const el = document.createElement("div");
  el.id = `view-${id}`;
  el.hidden = true;
  main.append(el);
  views[id] = el;
}
groupNav.innerHTML = GROUPS.map((g) => `<button data-group="${g.id}">${g.label}</button>`).join("");

const NAV_STORE = "pokertrainer.nav.v1";
let lastByGroup = {};
try {
  lastByGroup = JSON.parse(localStorage.getItem(NAV_STORE) || "{}").last || {};
} catch {}

let current = null;

/** Draws the header for the open tab: its group lit up along the top, the group's tabs under it. */
function drawNav(name) {
  const group = groupOf(name);
  groupNav.querySelectorAll("button").forEach((b) => {
    const on = b.dataset.group === group.id;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "true");
    else b.removeAttribute("aria-current");
  });
  tabNav.hidden = group.views.length < 2;
  if (tabNav.dataset.group !== group.id) {
    tabNav.dataset.group = group.id;
    tabNav.innerHTML = group.views.map((v) => `<button data-view="${v}" title="${VIEWS[v].desc}">${VIEWS[v].label}</button>`).join("");
  }
  tabNav.querySelectorAll("button").forEach((b) => {
    const on = b.dataset.view === name;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  // On a phone the rows scroll sideways: keep the open group and tab in sight.
  groupNav.querySelector("button.active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  tabNav.querySelector("button.active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

// ---- Showing a tab ---------------------------------------------------------------------------------

const started = {};

// Tabs that read what other tabs change (your log, your hands, the solve on pt-server) catch up
// each time they're opened again.
const refreshers = {
  // The Solver and the Drill share the solve on pt-server.
  solver: () => refreshSolver(views.solver),
  drill: () => refreshDrill(),
  home: () => refreshHome(),
  progress: () => refreshProgress(),
  plan: () => refreshPlan(),
  hands: () => refreshHands(),
  live: () => refreshLive(),
  bankroll: () => refreshBankroll(),
  exploits: () => refreshExploits(),
  variance: () => refreshVariance(),
  opponents: () => refreshOpponents(),
};

/**
 * Opens a tab. `push` adds it to the browser's history (so Back returns to the tab before),
 * `refresh` lets an open tab catch up with what changed elsewhere.
 */
function show(name, { refresh = true, push = true } = {}) {
  if (!views[name]) name = HOME;
  const changed = name !== current;
  current = name;
  for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
  drawNav(name);
  document.title = titleOf(name);
  if (`#${name}` !== location.hash) {
    try {
      if (push && changed) history.pushState(null, "", `#${name}`);
      else history.replaceState(null, "", `#${name}`);
    } catch {}
  }
  const group = groupOf(name).id;
  if (lastByGroup[group] !== name) {
    lastByGroup[group] = name;
    try {
      localStorage.setItem(NAV_STORE, JSON.stringify({ last: lastByGroup }));
    } catch {}
  }
  if (changed) scrollTo({ top: 0 });
  if (!started[name]) {
    started[name] = start(name).catch((e) => {
      views[name].innerHTML = `<p class="panel error">${e.message}</p>`;
    });
    return started[name];
  }
  if (refresh && refreshers[name]) return started[name].then(() => refreshers[name]());
  return started[name];
}

groupNav.onclick = (e) => {
  const b = e.target.closest("button[data-group]");
  if (b) show(groupTarget(b.dataset.group, lastByGroup));
};
tabNav.onclick = (e) => {
  const b = e.target.closest("button[data-view]");
  if (b) show(b.dataset.view);
};
document.querySelector("header h1 a")?.addEventListener("click", (e) => {
  e.preventDefault();
  show(HOME);
});
// Back, forward and addresses typed in by hand.
const follow = () => {
  const name = viewFromHash(location.hash) || HOME;
  if (name !== current) show(name, { push: false });
};
addEventListener("popstate", follow);
addEventListener("hashchange", follow);

// ---- Links between tabs ------------------------------------------------------------------------------

async function openStudy(spot, flop, path, cls, mode) {
  await show("study");
  await openInStudy(views.study, spot, flop, path, cls, mode);
}

/** Opens a pot from the preflop solver in the postflop Solver, ready for a board. */
async function openSolver(spot) {
  await show("solver");
  prefillSolver(views.solver, spot);
}

/** Solves a spot on a board in the postflop Solver, from the Library tab. */
async function solveInSolver(spot, board) {
  await show("solver", { refresh: false });
  solveSpotAt(views.solver, spot, board);
}

/** Opens a heads-up pot from the range explorer in the postflop Solver, with its board. */
async function openSolverBoard(spot, board) {
  await openSolver(spot);
  const input = views.solver.querySelector("#sv-board");
  if (input && board) input.value = board;
}

/** Opens a three-way pot from the preflop solver in the Multiway solver, ready for a board. */
async function openMultiway(spot) {
  await show("multiway");
  prefillMultiway(views.multiway, spot);
}

/** Opens a decision of the solve on pt-server in the postflop Solver, from the Drill. */
async function openSolverNode({ path, solution, cls }) {
  await show("solver");
  openSolverAt(views.solver, path, solution, cls);
}

/** Opens a decision of a preflop chart in the Preflop solver, from the Drill. */
async function openPreflop({ pack, history, cls }) {
  await show("pfsolver");
  await openPreflopAt(views.pfsolver, pack, history, cls);
}

/** Shows one of your imported hands in the Hands tab, from the Drill. */
async function showHand(key) {
  await show("hands", { refresh: false });
  await openHand(key);
}

/** Drills a spot picked in one of the solver tabs. */
async function drill(spec) {
  const shown = show("drill", { refresh: false }); // openDrill deals for the spec anyway
  openDrill(spec);
  await shown;
}

function start(name) {
  if (name === "home") return initHome(views.home, { onDrill: drill, onShow: (view) => show(view) });
  if (name === "builder") return initRangeBuilder(views.builder, { onOpenPreflop: openPreflop, onDrill: drill });
  if (name === "play") return initPlay(views.play, { onOpenProgress: () => show("progress") });
  if (name === "sheets") return initSheets(views.sheets);
  if (name === "plan") return initPlan(views.plan, { onDrill: drill, onShow: (view) => show(view) });
  if (name === "study") return initStudy(views.study, { onOpenSolver: solveInSolver });
  if (name === "ranges") return initExplorer(views.ranges, { onOpenSolver: openSolverBoard });
  if (name === "solver") return initSolver(views.solver, { onDrill: drill });
  if (name === "multiway") return initMultiway(views.multiway);
  if (name === "pfsolver") return initPreflopSolver(views.pfsolver, { onOpenSolver: openSolver, onOpenMultiway: openMultiway, onDrill: drill });
  if (name === "depths") return initDepths(views.depths, { onOpenStudy: (spot, flop) => openStudy(spot, flop) });
  if (name === "reports") return initReports(views.reports, { onOpenStudy: openStudy });
  if (name === "simplify") return initSimplify(views.simplify, { onOpenStudy: openStudy });
  if (name === "progress") return initProgress(views.progress, { onDrill: drill });
  if (name === "bankroll") return initBankroll(views.bankroll, { onDrill: drill, onOpenHand: showHand, onOpenVariance: () => show("variance") });
  if (name === "variance") return initVariance(views.variance, { onOpenBankroll: () => show("bankroll") });
  if (name === "exploits") return initExploits(views.exploits, { onDrill: drill, onOpenHand: showHand, onSolve: solveInSolver });
  if (name === "opponents") return initOpponents(views.opponents, { onDrill: drill, onOpenHand: showHand, onOpenHands: () => show("hands") });
  if (name === "live") return initLive(views.live, { onOpenHand: showHand });
  if (name === "hands") return initHands(views.hands, { onDrill: drill, onOpenPreflop: openPreflop, onOpenSolver: openSolverNode });
  return initDrill(views.drill, { onOpenStudy: openStudy, onOpenSolver: openSolverNode, onOpenPreflop: openPreflop, onOpenProgress: () => show("progress"), onOpenHand: showHand });
}

// Your imported hands also show on the Progress tab.
addProgressPanel(handsProgressPanel({ onOpen: () => show("hands"), refresh: refreshProgress }));

// ---- Wide tables ----------------------------------------------------------------------------------------

// Tables wider than their panel (on a phone, mostly) scroll sideways inside it instead of
// pushing the page wider or being cut off.
let fitQueued = false;
function fitTables() {
  fitQueued = false;
  for (const t of document.querySelectorAll("main table")) {
    if (!t.offsetParent) continue;
    t.classList.remove("too-wide");
    const room = t.parentElement.clientWidth;
    if (room && t.scrollWidth > room + 1) t.classList.add("too-wide");
  }
}
const queueFit = () => {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(fitTables);
};
new MutationObserver(queueFit).observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
addEventListener("resize", queueFit);

// The tab in the address (#drill), else Home.
show(startView({ hash: location.hash }), { push: false });
