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

const views = {
  drill: document.getElementById("view-drill"),
  play: document.getElementById("view-play"),
  progress: document.getElementById("view-progress"),
  plan: document.getElementById("view-plan"),
  live: document.getElementById("view-live"),
  hands: document.getElementById("view-hands"),
  bankroll: document.getElementById("view-bankroll"),
  variance: document.getElementById("view-variance"),
  opponents: document.getElementById("view-opponents"),
  exploits: document.getElementById("view-exploits"),
  study: document.getElementById("view-study"),
  reports: document.getElementById("view-reports"),
  depths: document.getElementById("view-depths"),
  simplify: document.getElementById("view-simplify"),
  sheets: document.getElementById("view-sheets"),
  pfsolver: document.getElementById("view-pfsolver"),
  builder: document.getElementById("view-builder"),
  solver: document.getElementById("view-solver"),
  multiway: document.getElementById("view-multiway"),
  ranges: document.getElementById("view-ranges"),
};
const started = {};

function show(name, { refresh = true } = {}) {
  for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
  document.querySelectorAll("header nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  // On a phone the tabs are one scrolling row: keep the open one in sight.
  document.querySelector("header nav button.active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  try {
    localStorage.setItem("pokertrainer.view", name);
  } catch {}
  if (!started[name]) {
    started[name] = start(name).catch((e) => {
      views[name].innerHTML = `<p class="panel error">${e.message}</p>`;
    });
    return started[name];
  }
  // The Solver and the Drill share the solve on pt-server: catch up with what the other changed.
  if (refresh && name === "solver") return started[name].then(() => refreshSolver(views.solver));
  if (refresh && name === "drill") return started[name].then(() => refreshDrill());
  if (refresh && name === "progress") return started[name].then(() => refreshProgress());
  if (refresh && name === "plan") return started[name].then(() => refreshPlan());
  if (refresh && name === "hands") return started[name].then(() => refreshHands());
  if (refresh && name === "live") return started[name].then(() => refreshLive());
  if (refresh && name === "bankroll") return started[name].then(() => refreshBankroll());
  if (refresh && name === "exploits") return started[name].then(() => refreshExploits());
  if (refresh && name === "variance") return started[name].then(() => refreshVariance());
  if (refresh && name === "opponents") return started[name].then(() => refreshOpponents());
  return started[name];
}

async function openStudy(spot, flop, path, cls, mode) {
  await show("study");
  await openInStudy(views.study, spot, flop, path, cls, mode);
}

/** Opens a pot from the preflop solver in the postflop Solver, ready for a board. */
async function openSolver(spot) {
  await show("solver");
  prefillSolver(views.solver, spot);
}

/** Solves a spot on a board in the postflop Solver, from the Study tab. */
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

document.querySelectorAll("header nav button").forEach((b) => (b.onclick = () => show(b.dataset.view)));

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
new MutationObserver(queueFit).observe(document.querySelector("main"), { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
addEventListener("resize", queueFit);

let initial = "drill";
try {
  initial = localStorage.getItem("pokertrainer.view") || initial;
} catch {}
// The Postflop trainer and Preflop drill tabs are now part of the Drill.
if (initial === "trainer" || initial === "preflop") initial = "drill";
show(views[initial] ? initial : "drill");
