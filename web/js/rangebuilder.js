// Range builder: paint the range you'd play in a preflop spot, then compare it with the solver's.
// Every hand you play differently is scored by the EV it gives up against the chart's best
// action, weighted by how often you hold it there. No DOM here: rangebuilderview.js draws it.

import * as pf from "./pfpack.js";
import { parseRange } from "./cards.js";

export const STORE = "pokertrainer.ranges.v1";
/** Classes that reach a spot less often than this aren't in the range there. */
export const MIN_REACH = 1e-3;
export const GROUPS = [["open", "Opening"], ["vsopen", "Facing an open"], ["vs3b", "Facing a 3-bet"]];

/**
 * The spots to build ranges for in a chart: everyone's open, every seat facing every open
 * (folded to them), and every opener facing every 3-bet. [{id, history, seat, name, group}].
 */
export function situations(pack) {
  const out = [];
  const visit = (history, raises, opener) => {
    const at = pf.walk(pack, history);
    const node = at?.node;
    if (!node || node.t || node.cut) return;
    const level = raises.length;
    const s = node.s;
    const steps = at.line.map((st, i) => ({ ...st, level: at.line.slice(0, i).filter((x) => x.kind === "raise" || x.kind === "allin").length, limpers: 0 }));
    const add = (group) => out.push({ id: history.join(","), history: history.slice(), seat: s, name: pf.spotName(steps, s), group, level });
    if (level === 0) add("open");
    else if (level === 1 && s !== opener) add("vsopen");
    else if (level === 2 && s === opener) add("vs3b");
    node.a.forEach(([kind], i) => {
      const next = [...history, i];
      if (kind === "fold") {
        // Keep folding round to the next seat; once the spot's actor has folded, nothing changes.
        if (level === 0 || (level === 1 && s !== opener) || (level === 2 && s !== opener)) visit(next, raises, opener);
      } else if (kind === "raise" && level === 0) visit(next, [s], s);
      else if (kind === "raise" && level === 1 && s !== opener) visit(next, [...raises, s], opener);
    });
  };
  visit([], [], null);
  // A seat facing an open and a 3-bet comes up once for each fold path; keep the first.
  const seen = new Set();
  return out.filter((x) => {
    const key = `${x.group}|${x.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Whether a class can be in the actor's range at a spot. */
export const inRange = (reach, c) => reach[c] >= MIN_REACH;

/** The default for an unpainted hand: fold (or check when there's no fold). */
export function defaultMix(actions) {
  const f = actions.findIndex(([k]) => k === "fold");
  const i = f >= 0 ? f : actions.findIndex(([k]) => k === "check");
  return actions.map((_, j) => (j === Math.max(0, i) ? 1 : 0));
}

/**
 * Paints `amount` (0 to 1) of action `a` into a hand's mix. Painting the fold (or check) action
 * clears the hand; otherwise the other playing actions shrink to make room and the rest folds.
 */
export function paintMix(mix, actions, a, amount) {
  const base = defaultMix(actions);
  const passive = base.indexOf(1);
  if (a === passive) return base;
  const out = (mix || base).slice();
  out[a] = amount;
  const others = actions.map((_, j) => j).filter((j) => j !== a && j !== passive);
  const room = Math.max(0, 1 - amount);
  const used = others.reduce((s, j) => s + out[j], 0);
  if (used > room) for (const j of others) out[j] = used > 0 ? (out[j] * room) / used : 0;
  out[passive] = Math.max(0, 1 - others.reduce((s, j) => s + out[j], 0) - amount);
  return out.map((x) => Math.round(x * 1000) / 1000);
}

/** Sets action `a` to the weights of a typed range ("AA,AKs,ATs+:0.5") in every hand it names. */
export function paintText(painted, actions, a, text) {
  const out = painted.slice();
  for (const [cls, w] of parseRange(text)) {
    const c = pf.CLASS_INDEX.get(cls);
    if (c === undefined || !(w > 0)) continue;
    out[c] = paintMix(out[c], actions, a, Math.min(1, w));
  }
  return out;
}

/** A hand's mix: what you painted, or the default. */
export const mixOf = (painted, actions, c) => painted[c] || defaultMix(actions);

/**
 * Your painted range against the solver's at a decision. `reach` is the actor's reach there.
 * Returns {classes, yours, solver, agree, lossEach, loss100, play: {yours, solver}, mistakes}:
 * `yours` and `solver` are the range's action frequencies, `agree` the share of the range played
 * the same way, `lossEach` the EV given up per hand dealt here in bb, `mistakes` the costliest hands.
 */
export function compareRange(node, reach, painted) {
  const k = node.a.length;
  const yours = new Array(k).fill(0);
  const solver = new Array(k).fill(0);
  const classes = [];
  let total = 0;
  let same = 0;
  let loss = 0;
  for (let c = 0; c < 169; c++) {
    if (!inRange(reach, c)) continue;
    const w = pf.COMBOS[c] * reach[c];
    const sf = pf.classFreqs(node, c);
    const ev = pf.classEvs(node, c);
    const yf = mixOf(painted, node.a, c);
    const best = Math.max(...ev);
    const yourEv = yf.reduce((s, f, i) => s + f * ev[i], 0);
    const l = Math.max(0, best - yourEv);
    const diff = yf.reduce((s, f, i) => s + Math.abs(f - sf[i]), 0) / 2;
    for (let i = 0; i < k; i++) {
      yours[i] += w * yf[i];
      solver[i] += w * sf[i];
    }
    total += w;
    same += w * (1 - diff);
    loss += w * l;
    classes.push({ c, cls: pf.CLASSES[c], w, yf, sf, ev, loss: l, diff });
  }
  const norm = (a) => a.map((x) => (total ? x / total : 0));
  const passive = defaultMix(node.a).indexOf(1);
  const y = norm(yours);
  const s = norm(solver);
  const mistakes = classes.filter((x) => x.loss > 0.005).sort((a, b) => b.w * b.loss - a.w * a.loss);
  return {
    classes, yours: y, solver: s,
    play: { yours: 1 - y[passive], solver: 1 - s[passive] },
    agree: total ? same / total : 1,
    lossEach: total ? loss / total : 0,
    loss100: total ? (loss / total) * 100 : 0,
    combos: total,
    mistakes,
  };
}

/** The solver's mix for every hand, as a painted range (to start from or to show). */
export function solverPainted(node, reach) {
  return Array.from({ length: 169 }, (_, c) => (inRange(reach, c) ? pf.classFreqs(node, c).map((x) => Math.round(x * 1000) / 1000) : null));
}

/** A hand's mistake in words: "You fold A5s; the solver 3-bets it 70% (0.25bb)". */
export function mistakeText(m, actions, level) {
  const name = (i) => pf.actionLabel(actions[i][0], actions[i][1], level);
  const top = (mix) => mix.map((f, i) => [f, i]).filter(([f]) => f >= 0.05).sort((a, b) => b[0] - a[0]);
  const desc = (mix) => top(mix).map(([f, i]) => (f >= 0.95 ? name(i) : `${name(i)} ${Math.round(f * 100)}%`)).join(", ");
  return { hand: m.cls, yours: desc(m.yf), solver: desc(m.sf), loss: m.loss };
}

/** A grade for a range, by the EV it gives up per hand dealt in the spot. */
export function rangeGrade(cmp) {
  if (cmp.lossEach <= 0.01) return { label: "Spot on", cls: "good" };
  if (cmp.lossEach <= 0.03) return { label: "Close", cls: "good" };
  if (cmp.lossEach <= 0.08) return { label: "Some leaks", cls: "ok" };
  return { label: "Far off", cls: "bad" };
}

/** Saved ranges, by chart and spot. */
export function loadRanges(storage = globalThis.localStorage) {
  try {
    const s = JSON.parse(storage?.getItem(STORE) || "null");
    if (s && typeof s === "object") return s;
  } catch {}
  return {};
}

export function saveRanges(ranges, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE, JSON.stringify(ranges));
  } catch {}
}

/** The key a range is saved under. */
export const rangeKey = (packId, history) => `${packId}|${history.join(",")}`;
