// The Daily quiz tab: today's puzzles (quiz.js), one at a time like the Drill. After each answer
// it shows the solver's play with the hand, how the rest of its hand type and the hands near its
// equity play, and the coach's explanation. A missed puzzle goes into the Drill's review queue to
// come back, spaced out, until you've learned it. quizlog.js keeps your answers and days.

import * as Q from "./quiz.js";
import * as QL from "./quizlog.js";
import { loadIndex, loadSolution, nodeHands, actionText, actionColor } from "./data.js";
import { cardsHtml, handClass } from "./cards.js";
import { grade } from "./progress.js";
import * as CV from "./coachview.js";
import * as R from "./review.js";

const ui = { root: null, hooks: {}, index: null, state: null, q: null, seq: 0, building: null, summary: false };

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const num = (x) => String(Math.round(x * 100) / 100);
const bb = (x) => `${num(x)}bb`;
const pct = (x) => `${Math.round(x * 100)}%`;
const MARK = { good: "✓", ok: "~", bad: "✗" };
const position = (p) => (p === "oop" ? "out of position" : "in position");
const table = () => ui.root.querySelector("#qz-table");

export async function initQuiz(root, hooks = {}) {
  ui.root = root;
  ui.hooks = hooks;
  root.innerHTML = `
    <div class="trainer quiz">
      <aside class="panel controls" id="qz-side"></aside>
      <section class="panel table" id="qz-table"><p class="hint">Loading today's quiz…</p></section>
    </div>`;
  root.querySelector("#qz-side").onclick = (e) => {
    const item = e.target.closest("[data-r]");
    if (item) openPuzzle(+item.dataset.r, +item.dataset.i);
  };
  document.addEventListener("keydown", onKey);
  ui.index = await loadIndex().catch(() => null);
  await refreshQuiz();
}

/** When the tab is shown again: a new day brings a new quiz, otherwise the puzzle on screen stays. */
export async function refreshQuiz() {
  if (!ui.root) return;
  const state = QL.loadQuiz();
  const sameDay = ui.state?.day === state.day;
  ui.state = state;
  if (sameDay && (ui.q || ui.summary || ui.building)) return drawSide();
  await start();
}

async function start() {
  if (!ui.index?.spots?.some((s) => s.flops.length)) {
    table().innerHTML = `<p class="hint">The quiz is made from the solution library, and there are no solved flops yet.</p>`;
    ui.root.querySelector("#qz-side").innerHTML = "";
    return;
  }
  if (!ui.state.rounds.length && !(await newRound())) return;
  const r = ui.state.rounds.length - 1;
  const next = firstOpen(r);
  if (next < 0) return drawSummary(r);
  await openPuzzle(r, next);
}

const firstOpen = (r) => ui.state.rounds[r]?.answers.findIndex((a) => !a) ?? -1;

/** Finds the next round's puzzles (the day's quiz first, then five more). False if none were found. */
async function newRound() {
  if (ui.building) return ui.building;
  const day = ui.state.day;
  const r = ui.state.rounds.length;
  ui.q = null;
  ui.summary = false;
  drawSide();
  table().innerHTML = `<p class="hint">Finding ${r ? "five more" : "today's"} puzzles in the library… <span id="qz-read"></span></p>`;
  ui.building = Q.buildSet(ui.index.spots, QL.seedOf(day, r), (id, flop) => loadSolution(id, flop, { keep: false }), {
    onProgress: (read) => {
      const el = ui.root.querySelector("#qz-read");
      if (el) el.textContent = `${read} solved flops read`;
    },
  })
    .then((puzzles) => {
      // A reload or another window may have made this round meanwhile: keep theirs.
      const now = QL.loadQuiz();
      ui.state = now;
      if (now.day === day && now.rounds.length === r && puzzles.length) {
        QL.addRound(now, puzzles);
        QL.saveQuiz(now);
      }
      return now.rounds.length > r;
    })
    .catch(() => false)
    .finally(() => {
      ui.building = null;
    });
  const ok = await ui.building;
  if (!ok) {
    table().innerHTML = `<p class="hint">Couldn't find puzzles in the library right now. Check your connection and open the tab again.</p>`;
    drawSide();
  }
  return ok;
}

// ---- One puzzle -------------------------------------------------------------------------------

/** What a list or summary says about a puzzle before it's answered: whose decision and what they face. */
function situation(p, spot) {
  const hero = p.path.length % 2 ? spot.ip : spot.oop; // on the flop the players take turns, OOP first
  const last = p.path.at(-1) || "";
  const what = !last ? "first to act" : last === "Check" ? "checked to" : /^Raise/.test(last) ? "facing a raise" : /^All-in/.test(last) ? "facing an all-in" : "facing a bet";
  return `${hero} ${what}`;
}

async function puzzleQuestion(p) {
  const spot = ui.index.spots.find((s) => s.id === p.spot);
  if (!spot) return null;
  const sol = await loadSolution(p.spot, p.flop);
  const node = sol.byPath.get(p.path.join(" / "));
  const hands = node ? nodeHands(node) : [];
  const hand = hands.find((h) => h.combo === p.combo);
  if (!hand) return null;
  return {
    p, spot, sol, node, hand, hands,
    names: { oop: spot.oop, ip: spot.ip },
    hero: node.player,
    actions: node.actions.map((a) => ({ text: actionText(a), color: actionColor(a, node.actions) })),
    board: p.flop,
    combo: p.combo,
    key: { id: `flops|${spot.id}|${p.flop}|${node.path.join("/")}|${p.combo}`, src: "flops", spot: spot.id, flop: p.flop, path: node.path, combo: p.combo },
  };
}

async function openPuzzle(r, i) {
  const round = ui.state.rounds[r];
  const p = round?.puzzles[i];
  if (!p || ui.building) return;
  const seq = ++ui.seq;
  ui.summary = false;
  table().classList.add("waiting");
  const q = await puzzleQuestion(p).catch(() => null);
  if (seq !== ui.seq) return;
  table().classList.remove("waiting");
  if (!q) {
    // The library was solved again since and the hand no longer plays to this decision.
    if (!round.answers[i]) {
      QL.recordAnswer(ui.state, r, i, { skipped: true });
      QL.saveQuiz(ui.state);
    }
    return nextStep(r);
  }
  Object.assign(q, { r, i, n: round.puzzles.length });
  ui.q = q;
  renderQuestion(q);
  const done = round.answers[i];
  if (done && !done.skipped) {
    q.answered = true;
    q.choice = Math.max(0, q.node.labels.indexOf(done.choice));
    markChoice(q);
    renderResult(q);
  }
  drawSide();
}

/** "BB checks, BTN bets 1.8bb (33%)": the flop so far. */
function lineText(q) {
  const { sol, node, names } = q;
  if (!node.path.length) return "First to act on the flop.";
  const steps = node.path.map((label, k) => {
    const actor = sol.byPath.get(node.path.slice(0, k).join(" / "));
    const a = actor.actions[actor.labels.indexOf(label)];
    return `${esc(names[actor.player])} ${verbs(a).third}`;
  });
  return `${steps.join(", ")}.`;
}

/** An action as a verb: {base: "raise to 5.4bb", third: "raises to 5.4bb"}. */
function verbs(a) {
  switch (a.type) {
    case "fold": return { base: "fold", third: "folds" };
    case "check": return { base: "check", third: "checks" };
    case "call": return { base: "call", third: "calls" };
    case "bet": return { base: `bet ${a.pct}%`, third: `bets ${bb(a.add_bb)} (${a.pct}%)` };
    case "raise": return { base: `raise to ${bb(a.to_bb)}`, third: `raises to ${bb(a.to_bb)}` };
    case "allin": return { base: "go all-in", third: "goes all-in" };
    default: return { base: a.type, third: a.type };
  }
}

function renderQuestion(q) {
  const { node, spot, names, hero } = q;
  const villain = names[hero === "oop" ? "ip" : "oop"];
  const raised = /^(Raise|All-in)/.test(node.path.at(-1) || "");
  const round = q.r ? `Five more · ${q.i + 1} of ${q.n}` : `Puzzle ${q.i + 1} of ${q.n}`;
  table().innerHTML = `
    <p class="spotname">${round} · ${esc(spot.name)}</p>
    <div class="board">${cardsHtml(q.board, "big")}</div>
    <p class="line">${lineText(q)}</p>
    <p class="pot">Pot <b>${bb(node.pot_bb)}</b>${node.to_call_bb > 0 ? ` · ${esc(villain)} ${raised ? "raised" : "bet"}, you face <b>${bb(node.to_call_bb)}</b>` : ""}</p>
    <div class="hero"><span>You are <b>${esc(names[hero])}</b> (${position(hero)}) with</span><div class="hole">${cardsHtml(q.combo, "big")}</div></div>
    <p class="hint qz-ask">The solver plays this hand differently from most hands like it. What does it do?</p>
    <div class="answers">${q.actions.map((a, i) => `<button data-i="${i}"><kbd>${i + 1}</kbd>${esc(a.text)}</button>`).join("")}</div>
    <div id="qz-result"></div>`;
  table().querySelector(".answers").onclick = (e) => {
    const i = e.target.closest("button")?.dataset.i;
    if (i !== undefined) answer(+i);
  };
}

function markChoice(q) {
  table().querySelectorAll(".answers button").forEach((b, i) => {
    b.disabled = true;
    if (i === q.choice) b.classList.add("chosen");
  });
}

function answer(choice) {
  const q = ui.q;
  if (!q || q.answered) return;
  q.answered = true;
  q.justAnswered = true;
  q.choice = choice;
  const { hand, node } = q;
  const lossBb = Math.max(0, Math.max(...hand.ev) - hand.ev[choice]);
  const g = grade(lossBb, node.pot_bb, hand.strat[choice]);
  QL.recordAnswer(ui.state, q.r, q.i, { choice: node.labels[choice], grade: g.label, cls: g.cls, loss: Math.round(lossBb * 1000) / 1000 });
  QL.saveQuiz(ui.state);
  markChoice(q);
  renderResult(q);
  drawSide();
  if (g.cls !== "good") saveForReview(q);
}

/** A missed puzzle goes into the Drill's review queue, like a missed flop in the Drill. */
async function saveForReview(q) {
  try {
    const drill = await import("./drill.js");
    q.schedule = drill.recordDecision(null, q.key, false) || null;
  } catch {
    q.schedule = null;
  }
  if (ui.q === q) {
    const el = ui.root.querySelector("#qz-schedule");
    if (el) el.textContent = scheduleText(q);
  }
}

function scheduleText(q) {
  if (q.schedule) return `Saved to your Drill reviews: it comes back ${R.whenText(q.schedule.due, Date.now())}, then spaced out until you've learned it.`;
  if (q.justAnswered && q.schedule === undefined) return "Saving it to your Drill reviews…";
  if (q.justAnswered) return "Couldn't save it to your Drill reviews.";
  return "Missed puzzles go into your Drill reviews (Flop drills).";
}

function renderResult(q) {
  const { hand, node, p, choice } = q;
  const top = Math.max(...hand.ev);
  const best = hand.ev.indexOf(top);
  const lossBb = Math.max(0, top - hand.ev[choice]);
  const lossPct = node.pot_bb > 0 ? (lossBb / node.pot_bb) * 100 : 0;
  const g = grade(lossBb, node.pot_bb, hand.strat[choice]);
  const why = g.cls === "good"
    ? hand.strat[choice] > 0.98 ? "The solver always plays this." : `The solver plays this ${pct(hand.strat[choice])} of the time.`
    : `The best play is ${esc(q.actions[best].text)}.`;
  const rows = q.actions.map((a, i) => `<tr class="${i === choice ? "chosen" : ""}">
      <td><i style="background:${a.color}"></i>${esc(a.text)}</td>
      <td><div class="mini"><span style="width:${hand.strat[i] * 100}%;background:${a.color}"></span></div>${pct(hand.strat[i])}</td>
      <td class="${i === best ? "best" : ""}">${hand.ev[i].toFixed(2)}bb</td>
      <td>${(top - hand.ev[i]).toFixed(2)}</td></tr>`).join("");
  const last = ui.state.rounds.every((round) => round.answers.every(Boolean));
  const facts = (() => {
    try {
      return CV.libraryFacts({ sol: q.sol, node, combo: q.combo, board: q.board, names: q.names, chosen: choice, aggressor: CV.aggressorOf(q.spot) });
    } catch {
      return null;
    }
  })();
  const expl = CV.explain(facts);
  table().querySelector("#qz-result").innerHTML = `
    <div class="verdict ${g.cls}"><b>${g.label}</b> · EV lost ${lossBb.toFixed(2)}bb (${lossPct.toFixed(1)}% of pot). ${why}</div>
    <p class="qz-twist">${twistHtml(q)}</p>
    ${g.cls === "good" ? "" : `<p class="schedule" id="qz-schedule">${esc(scheduleText(q))}</p>`}
    <table class="combos result">
      <thead><tr><th>Action</th><th>Solver frequency</th><th>EV</th><th>Loss</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="hint">EV is what the hand expects to win from here in bb, counting the chips already in the pot. Loss is the gap to the best action.</p>
    <div class="next">
      <button id="qz-next" class="primary">${last ? "See how you did" : "Next puzzle"} <kbd>Space</kbd></button>
      ${ui.hooks.onOpenStudy ? `<button id="qz-open" class="link">Open in the Library</button>` : ""}
    </div>
    <details class="coach" open>
      <summary>Coach: why the solver plays it this way</summary>
      ${expl ? CV.explanationHtml(expl) : `<p class="meta">The coach has nothing to add for this decision.</p>`}
    </details>`;
  const res = table().querySelector("#qz-result");
  res.querySelector("#qz-next").onclick = () => nextStep(q.r);
  res.querySelector("#qz-open")?.addEventListener("click", () => ui.hooks.onOpenStudy(q.spot.id, q.board, node.path, handClass(q.combo)));
}

/** After a puzzle: the round's next open puzzle, else the latest round's, else the round's summary. */
function nextStep(r) {
  for (const at of [r, ui.state.rounds.length - 1]) {
    const i = firstOpen(at);
    if (i >= 0) return openPuzzle(at, i);
  }
  drawSummary(r);
}

/** What the puzzle is about: how the others play, and how the solver plays this hand. */
function twistHtml(q) {
  const { node, hand, p } = q;
  const o = Q.others(node, q.board, q.combo, q.hands);
  let play = node.labels.indexOf(p.play);
  let usual = node.labels.indexOf(p.usual);
  if (play < 0) play = hand.strat.indexOf(Math.max(...hand.strat));
  if (usual < 0) usual = o.type.f.indexOf(Math.max(...o.type.f));
  const cls = handClass(q.combo);
  const often = (x) => (x > 0.98 ? "every time" : `${pct(x)} of the time`);
  const solver = `The solver ${verbs(node.actions[play]).third} with ${esc(cls)} ${often(hand.strat[play])}.`;
  if (usual === play) return `<b>Most other ${esc(Q.typeWords(o.cat))} play it the same way here.</b> ${solver}`;
  const type = `Most other ${esc(Q.typeWords(o.cat))} here ${verbs(node.actions[usual]).base} (${pct(o.type.f[usual])})`;
  const near = o.near.w >= Q.RULES.minNear && o.near.f[usual] >= o.near.f[play]
    ? `, and so do hands with about the same equity (${pct(o.near.f[usual])} of hands with ${pct(o.near.lo)} to ${pct(o.near.hi)} equity, against your ${pct(hand.eq)})`
    : "";
  const kind = Q.KINDS[p.kind];
  return `${kind ? `<b>${esc(kind.name)}.</b> ` : ""}${type}${near}. ${solver}`;
}

// ---- Summary and side panel ---------------------------------------------------------------------

function drawSummary(r = ui.state.rounds.length - 1) {
  ui.q = null;
  ui.summary = true;
  ++ui.seq;
  const round = ui.state.rounds[r];
  const st = QL.quizStatus(ui.state);
  const answers = round.answers.filter((a) => a && !a.skipped);
  const right = answers.filter((a) => a.cls === "good").length;
  const missed = answers.length - right;
  const head = r === 0 ? `Today's quiz: ${right} of ${answers.length} right` : `Five more: ${right} of ${answers.length} right`;
  const streak = st.streak ? `<p class="qz-streakline"><b>${st.streak}</b> day${st.streak === 1 ? "" : "s"} in a row${st.best > st.streak ? ` · best ${st.best}` : ""}</p>` : "";
  table().innerHTML = `
    <div class="qz-summary">
      <h2>${head}</h2>
      ${streak}
      <ul class="qz-review">${round.puzzles.map((p, i) => reviewItem(p, round.answers[i], r, i)).join("")}</ul>
      ${missed ? `<p class="meta">The ${missed === 1 ? "one you missed is" : `${missed} you missed are`} in your Drill reviews. ${missed === 1 ? "It comes" : "They come"} back 10 minutes after you missed ${missed === 1 ? "it" : "them"}, then after 1, 3, 7, 16 and 35 days.</p>` : ""}
      <div class="next">
        <button class="primary" id="qz-more">Five more</button>
        ${missed && ui.hooks.onDrill ? `<button class="secondary" id="qz-drill">Review mistakes in the Drill</button>` : ""}
      </div>
      <p class="hint">A new quiz every day. Five more are extra practice and don't count toward your days in a row.</p>
    </div>`;
  table().querySelector(".qz-review").onclick = (e) => {
    const li = e.target.closest("[data-r]");
    if (li) openPuzzle(+li.dataset.r, +li.dataset.i);
  };
  table().querySelector("#qz-more").onclick = async () => {
    if (await newRound()) start();
  };
  table().querySelector("#qz-drill")?.addEventListener("click", () => ui.hooks.onDrill({ review: "flops" }));
  drawSide();
}

function reviewItem(p, a, r, i) {
  const spot = ui.index.spots.find((s) => s.id === p.spot);
  const kind = Q.KINDS[p.kind]?.name || "";
  if (!a || a.skipped) {
    return `<li class="skipped"><span class="qz-mark">–</span><span>${esc(spot ? situation(p, spot) : p.spot)} · no longer in the library</span></li>`;
  }
  return `<li data-r="${r}" data-i="${i}" class="${a.cls}">
      <span class="qz-mark ${a.cls}">${MARK[a.cls]}</span>
      <span class="qz-cards">${cardsHtml(p.flop, "tiny")} ${cardsHtml(p.combo, "tiny")}</span>
      <span><b>${esc(kind)}</b> · ${esc(spot ? situation(p, spot) : "")}<br><small class="meta">You: ${esc(a.choice)} · Solver: ${esc(p.play)}</small></span>
    </li>`;
}

function drawSide() {
  const side = ui.root?.querySelector("#qz-side");
  if (!side || !ui.state) return;
  const st = QL.quizStatus(ui.state);
  const date = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const rounds = ui.state.rounds.map((round, r) => `
      ${r ? `<h4>Five more${ui.state.rounds.length > 2 ? ` · ${r}` : ""}</h4>` : ""}
      <ol class="qz-list">${round.puzzles.map((p, i) => listItem(p, round.answers[i], r, i)).join("")}</ol>`).join("");
  const days = QL.recentDays(ui.state.days);
  side.innerHTML = `
    <h3>Daily quiz <small>${esc(date)}</small></h3>
    <p class="meta">Five spots from the solved library where the solver plays a hand unlike most hands like it: same hand type, about the same equity, a different play.</p>
    ${rounds || `<p class="hint">Finding today's puzzles…</p>`}
    <div class="qz-days" title="The last 14 days">
      ${days.map((d) => `<span class="${d.n >= (d.of || QL.PER_DAY) ? "done" : d.n ? "part" : ""}" title="${esc(d.day)}${d.n ? `: ${d.right} of ${d.n} right` : ""}"></span>`).join("")}
    </div>
    <p class="meta">${st.streak ? `<b>${st.streak}</b> day${st.streak === 1 ? "" : "s"} in a row` : "Finish today's five to start a streak"}${st.best > st.streak ? ` · best ${st.best}` : ""}</p>
    <p class="hint">Missed puzzles go into the Drill's review queue (Flop drills), to come back spaced out like the Drill's own mistakes. The quiz doesn't count in your Drill stats: its spots are picked to be hard.</p>`;
}

function listItem(p, a, r, i) {
  const spot = ui.index?.spots.find((s) => s.id === p.spot);
  const here = ui.q && ui.q.r === r && ui.q.i === i;
  const cls = [here ? "here" : "", a?.skipped ? "skipped" : a?.cls || ""].join(" ").trim();
  const mark = a ? (a.skipped ? "–" : MARK[a.cls]) : here ? "•" : "";
  return `<li class="${cls}" ${a?.skipped ? "" : `data-r="${r}" data-i="${i}"`}>
      <span class="qz-mark ${a?.cls || ""}">${mark}</span>
      <span>${esc(spot ? situation(p, spot) : p.spot)}${a && !a.skipped ? ` · <small>${esc(Q.KINDS[p.kind]?.name || "")}</small>` : ""}</span>
    </li>`;
}

function onKey(e) {
  const root = ui.root;
  if (!root?.isConnected || root.hidden) return;
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  const q = ui.q;
  if (!q) return;
  if (q.answered) {
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      root.querySelector("#qz-next")?.click();
    }
  } else if (/^[1-9]$/.test(e.key)) {
    const i = +e.key - 1;
    if (i < q.actions.length) answer(i);
  }
}
