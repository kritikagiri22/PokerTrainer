// The review coach on the page: draws the coach's explanations (coach.js) and gathers what they
// need for a decision from wherever it comes from: the library's flop solves, the solve on
// pt-server (/api/coach), a preflop chart, or the facts saved with a hand's analysis.

import * as C from "./coach.js";
import { cardsHtml } from "./cards.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Coach text as HTML: {Ks7d2c} becomes cards. */
export function coachText(text) {
  return esc(text).replace(/\{((?:[2-9TJQKA][shdc])+)\}/g, (_, cards) => `<span class="coach-cards">${cardsHtml(cards, "tiny")}</span>`);
}

/** The explanation of a decision from its facts: postflop or preflop. */
export function explain(facts, opts = {}) {
  if (!facts) return null;
  return facts.kind === "pre" ? C.explainPreflop(facts) : C.explainPostflop(facts, opts);
}

/** An explanation as HTML: the headline, then a labelled paragraph for each part. */
export function explanationHtml(expl, { skip = [], headline = true } = {}) {
  if (!expl) return "";
  const items = expl.items.filter((it) => !skip.includes(it.key));
  return `${headline ? `<p class="coach-head">${coachText(expl.headline)}</p>` : ""}
    <dl class="coach-items">${items.map((it) => `<div class="coach-item coach-${it.key}"><dt>${esc(it.label)}</dt><dd>${coachText(it.text)}</dd></div>`).join("")}</dl>`;
}

/** Who raised last before the flop in a spot, from its description ("BTN opens 2.5bb, BB 3-bets..."): "oop", "ip" or null. */
export function aggressorOf(spot) {
  const all = [...String(spot?.description || "").matchAll(/\b(\w+) (?:opens|raises|[2-5]-bets)\b/g)];
  const who = all.at(-1)?.[1];
  return who && who === spot.oop ? "oop" : who && who === spot.ip ? "ip" : null;
}

/** "bet" or "raise": what a player faces after these actions on a street (null when nothing to call). */
export function facingOf(toCall, aggressiveActions) {
  return toCall > 0 ? (aggressiveActions >= 2 ? "raise" : "bet") : null;
}

/** Facts for a decision of the library's flop solves (data.js loadSolution). */
export function libraryFacts({ sol, node, combo, board, names, chosen = null, aggressor = null, depth = null }) {
  const { other, answers } = C.fromLibrary(sol, node);
  const aggressive = node.path.filter((l) => /^(Bet|Raise|All-in)/.test(l)).length;
  const facts = C.postflopFacts({ node, combo, board, names, chosen, other, answers, aggressor, facing: facingOf(node.to_call_bb, aggressive) });
  // {solved, hand} in bb when the library's solve is at another depth than the hand was played at.
  if (depth && Math.abs(Math.log(depth.solved / depth.hand)) > Math.log(1.05)) facts.depth = depth;
  return facts;
}

/**
 * Facts for a decision of the solve on pt-server, from its /api/coach. `api(path, body)` posts
 * to the server.
 */
export async function serverFacts(api, { history, solution = "gto", combo, names, chosen = null, change = null, aggressor = null, facing = null }) {
  const node = await api("coach", { history, solution });
  return C.postflopFacts({ node, combo, names, chosen, other: node.other, answers: node.answers, change, aggressor, facing });
}

/** Facts for a preflop decision of a chart, or null if the line isn't in it. */
export function preflopFacts(pack, history, combo, chosen = null) {
  return C.preflopFacts({ pack, history, combo, chosen });
}
