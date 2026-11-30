// The app's tabs and how they're grouped. app.js builds the header from this: the groups along
// the top and the open group's tabs in a row under them. Each tab is a view: its element is
// `view-<id>` and its address is `#<id>`, so the browser's back button and bookmarks work.
//
// No DOM here, so the tests can check it.

/** A tab: its short label in the group's row, its full name and what it's for. */
export const VIEWS = {
  home: { label: "Home", name: "Home", desc: "Today's study, your top leak and everything else in one place." },

  drill: { label: "Drill", name: "Drill", desc: "Spots from the solvers, preflop and postflop, graded by the EV each decision loses." },
  quiz: { label: "Daily quiz", name: "Daily quiz", desc: "Five spots a day where the solver plays a hand unlike most hands like it." },
  play: { label: "Play vs solver", name: "Play vs solver", desc: "Whole 6-max hands against the solver, from preflop to the river, graded as you go." },
  live: { label: "Live", name: "Live session", desc: "Log a live session and its hands from your phone, and look spots up at the table." },

  study: { label: "Library", name: "Library", desc: "Browse the presolved spots like a solver: any flop, every hand, turn and river." },
  reports: { label: "Reports", name: "Reports", desc: "One decision across every solved flop, and aggregated by texture." },
  depths: { label: "Stack depth", name: "Stack depth", desc: "One spot from 40bb to 260bb side by side, with what changes." },
  simplify: { label: "Simplify", name: "Simplify", desc: "Simple rules for a decision by texture, and the EV they give up." },
  sheets: { label: "Cheat sheets", name: "Cheat sheets", desc: "Printable preflop grids with one action per hand, against any player type." },
  builder: { label: "Range builder", name: "Range builder", desc: "Paint the preflop ranges you play and compare them with the chart." },

  pfsolver: { label: "Preflop", name: "Preflop solver", desc: "GTO ranges for every seat with the EV of every hand, or solve your own." },
  solver: { label: "Postflop", name: "Postflop solver", desc: "Solve any heads-up spot on your machine, lock nodes and solve exploits." },
  multiway: { label: "Multiway", name: "Multiway solver", desc: "Three-way pots: every player's strategy, EV and equity on every street." },
  ranges: { label: "Range vs range", name: "Range vs range", desc: "Two ranges on a board: equity, nut advantage, hand types and runouts." },

  hands: { label: "Hands", name: "Hands", desc: "Import your hand histories and grade every decision you made." },
  exploits: { label: "Exploits", name: "Exploits", desc: "Your own leaks, ranked by what an opponent who noticed them would win." },
  opponents: { label: "Opponents", name: "Opponents", desc: "Every player in your hands: stats, player type, sizing tells and how to beat them." },

  progress: { label: "Progress", name: "Progress", desc: "Your Drill accuracy and EV lost over time, by situation." },
  plan: { label: "Plan", name: "Study plan", desc: "A study week built from your leaks, with a check of what got better." },
  bankroll: { label: "Bankroll", name: "Bankroll", desc: "Your sessions, win rate, rake and all-in luck, by stake." },
  variance: { label: "Variance", name: "Variance", desc: "Risk of ruin, the swings to expect and what it takes to move up." },
  tilt: { label: "Tilt", name: "Tilt and session quality", desc: "How well you play each session, and whether big losses, being stuck or long sessions make you play worse." },
};

/** The groups along the top, each with its tabs in order. */
export const GROUPS = [
  { id: "home", label: "Home", views: ["home"] },
  { id: "play", label: "Play", desc: "Make decisions and get graded on them.", views: ["drill", "quiz", "play", "live"] },
  { id: "study", label: "Study", desc: "Learn how the solver plays.", views: ["study", "reports", "depths", "simplify", "sheets", "builder"] },
  { id: "solve", label: "Solve", desc: "Run the solvers on your own spots.", views: ["pfsolver", "solver", "multiway", "ranges"] },
  { id: "review", label: "Review", desc: "Go over the hands you played and the players you met.", views: ["hands", "exploits", "opponents"] },
  { id: "track", label: "Track", desc: "Your results and your study over time.", views: ["progress", "plan", "bankroll", "variance", "tilt"] },
];

export const HOME = "home";

const GROUP_OF = new Map(GROUPS.flatMap((g) => g.views.map((v) => [v, g])));

/** The group a tab is in (Home's for an unknown tab). */
export function groupOf(view) {
  return GROUP_OF.get(view) || GROUPS[0];
}

/** Old names of tabs that are now part of another one. */
const RENAMED = { trainer: "drill", preflop: "drill" };

/** The tab an address names ("#drill", "drill" or "#/drill"), or null. */
export function viewFromHash(hash) {
  const id = String(hash || "").replace(/^#\/?/, "").split(/[?&/]/)[0].toLowerCase();
  const view = RENAMED[id] || id;
  return VIEWS[view] ? view : null;
}

/**
 * The tab to open when the app starts: the one in the address, else the one open before a reload
 * of this browser tab, else Home.
 */
export function startView({ hash = "", last = null } = {}) {
  return viewFromHash(hash) || viewFromHash(last) || HOME;
}

/** The tab a group opens: the one you had open in it last, else its first. */
export function groupTarget(group, lastByGroup = {}) {
  const g = GROUPS.find((x) => x.id === group);
  if (!g) return HOME;
  const last = lastByGroup[group];
  return g.views.includes(last) ? last : g.views[0];
}

/** "Postflop solver · PokerTrainer", the browser tab's title for a tab. */
export function titleOf(view) {
  return view === HOME || !VIEWS[view] ? "PokerTrainer" : `${VIEWS[view].name} · PokerTrainer`;
}
