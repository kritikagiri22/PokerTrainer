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
  solver: (m) => m.refreshSolver(views.solver),
  drill: (m) => m.refreshDrill(),
  home: (m) => m.refreshHome(),
  quiz: (m) => m.refreshQuiz(),
  progress: (m) => m.refreshProgress(),
  plan: (m) => m.refreshPlan(),
  hands: (m) => m.refreshHands(),
  live: (m) => m.refreshLive(),
  bankroll: (m) => m.refreshBankroll(),
  exploits: (m) => m.refreshExploits(),
  variance: (m) => m.refreshVariance(),
  tilt: (m) => m.refreshTilt(),
  opponents: (m) => m.refreshOpponents(),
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
      // Most often the tab's code couldn't be downloaded (a phone that lost its connection):
      // it's tried again the next time the tab is opened.
      delete started[name];
      const text = String(e?.message || e).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
      views[name].innerHTML = `<p class="panel error">Couldn't open this tab (${text}). Check your connection and open it again.</p>`;
    });
    return started[name];
  }
  if (refresh && refreshers[name]) return started[name].then((m) => m && refreshers[name](m));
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

// ---- Each tab's code ------------------------------------------------------------------------------------

// A tab's code is loaded the first time it opens, so the first screen only waits for its own
// (on a phone, the whole app's code took seconds to load and compile before anything showed).
const CODE = {
  home: () => import("./homeview.js"),
  drill: () => import("./drill.js"),
  quiz: () => import("./quizview.js"),
  play: () => import("./playview.js"),
  live: () => import("./liveview.js"),
  study: () => import("./study.js"),
  reports: () => import("./reports.js"),
  depths: () => import("./depthview.js"),
  simplify: () => import("./simplifyview.js"),
  sheets: () => import("./cheatsheetview.js"),
  builder: () => import("./rangebuilderview.js"),
  pfsolver: () => import("./pfsolver.js"),
  solver: () => import("./solver.js"),
  multiway: () => import("./multiway.js"),
  ranges: () => import("./explorerview.js"),
  hands: () => import("./handsview.js"),
  exploits: () => import("./exploitview.js"),
  opponents: () => import("./opponentsview.js"),
  progress: () => import("./progressview.js"),
  plan: () => import("./planview.js"),
  bankroll: () => import("./bankrollview.js"),
  variance: () => import("./varianceview.js"),
  tilt: () => import("./tiltview.js"),
};

/** Opens a tab and hands back its code, once the tab is ready. */
async function open(name, opts) {
  await show(name, opts);
  return CODE[name]();
}

// ---- Links between tabs ------------------------------------------------------------------------------

async function openStudy(spot, flop, path, cls, mode) {
  const m = await open("study");
  await m.openInStudy(views.study, spot, flop, path, cls, mode);
}

/** Opens a pot from the preflop solver in the postflop Solver, ready for a board. */
async function openSolver(spot) {
  const m = await open("solver");
  m.prefillSolver(views.solver, spot);
}

/** Solves a spot on a board in the postflop Solver, from the Library tab. */
async function solveInSolver(spot, board) {
  const m = await open("solver", { refresh: false });
  m.solveSpotAt(views.solver, spot, board);
}

/** Opens a heads-up pot from the range explorer in the postflop Solver, with its board. */
async function openSolverBoard(spot, board) {
  await openSolver(spot);
  const input = views.solver.querySelector("#sv-board");
  if (input && board) input.value = board;
}

/** Opens a three-way pot from the preflop solver in the Multiway solver, ready for a board. */
async function openMultiway(spot) {
  const m = await open("multiway");
  m.prefillMultiway(views.multiway, spot);
}

/** Opens a decision of the solve on pt-server in the postflop Solver, from the Drill. */
async function openSolverNode({ path, solution, cls }) {
  const m = await open("solver");
  m.openSolverAt(views.solver, path, solution, cls);
}

/** Opens a decision of a preflop chart in the Preflop solver, from the Drill. */
async function openPreflop({ pack, history, cls }) {
  const m = await open("pfsolver");
  await m.openPreflopAt(views.pfsolver, pack, history, cls);
}

/** Shows one of your imported hands in the Hands tab, from the Drill. */
async function showHand(key) {
  const m = await open("hands", { refresh: false });
  await m.openHand(key);
}

/** Drills a spot picked in one of the solver tabs. */
async function drill(spec) {
  const shown = show("drill", { refresh: false }); // openDrill deals for the spec anyway
  (await CODE.drill()).openDrill(spec);
  await shown;
}

const onShow = (view) => show(view);

/** Loads a tab's code and draws the tab. Resolves to the tab's module. */
async function start(name) {
  const m = await CODE[name]();
  const v = views[name];
  if (name === "home") await m.initHome(v, { onDrill: drill, onShow });
  else if (name === "builder") await m.initRangeBuilder(v, { onOpenPreflop: openPreflop, onDrill: drill });
  else if (name === "play") await m.initPlay(v, { onOpenProgress: () => show("progress") });
  else if (name === "quiz") await m.initQuiz(v, { onDrill: drill, onOpenStudy: openStudy });
  else if (name === "sheets") await m.initSheets(v);
  else if (name === "plan") await m.initPlan(v, { onDrill: drill, onShow });
  else if (name === "study") await m.initStudy(v, { onOpenSolver: solveInSolver });
  else if (name === "ranges") await m.initExplorer(v, { onOpenSolver: openSolverBoard });
  else if (name === "solver") await m.initSolver(v, { onDrill: drill });
  else if (name === "multiway") await m.initMultiway(v);
  else if (name === "pfsolver") await m.initPreflopSolver(v, { onOpenSolver: openSolver, onOpenMultiway: openMultiway, onDrill: drill });
  else if (name === "depths") await m.initDepths(v, { onOpenStudy: (spot, flop) => openStudy(spot, flop) });
  else if (name === "reports") await m.initReports(v, { onOpenStudy: openStudy });
  else if (name === "simplify") await m.initSimplify(v, { onOpenStudy: openStudy });
  else if (name === "progress") {
    // Your imported hands also show on the Progress tab.
    const hands = await CODE.hands();
    m.addProgressPanel(hands.handsProgressPanel({ onOpen: () => show("hands"), refresh: m.refreshProgress }));
    await m.initProgress(v, { onDrill: drill });
  } else if (name === "bankroll") await m.initBankroll(v, { onDrill: drill, onOpenHand: showHand, onOpenVariance: () => show("variance") });
  else if (name === "variance") await m.initVariance(v, { onOpenBankroll: () => show("bankroll") });
  else if (name === "tilt") await m.initTilt(v, { onOpenHand: showHand, onShow: (view) => show(view) });
  else if (name === "exploits") await m.initExploits(v, { onDrill: drill, onOpenHand: showHand, onSolve: solveInSolver });
  else if (name === "opponents") await m.initOpponents(v, { onDrill: drill, onOpenHand: showHand, onOpenHands: () => show("hands") });
  else if (name === "live") await m.initLive(v, { onOpenHand: showHand });
  else if (name === "hands") await m.initHands(v, { onDrill: drill, onOpenPreflop: openPreflop, onOpenSolver: openSolverNode });
  else await m.initDrill(v, { onOpenStudy: openStudy, onOpenSolver: openSolverNode, onOpenPreflop: openPreflop, onOpenProgress: () => show("progress"), onOpenHand: showHand });
  return m;
}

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
