// Tilt and session quality: how well you play each session of your imported hands, and whether
// you play worse after a big loss or a bad beat, after a big win, when you're stuck, late in a long
// session or at some time of day. Measured two ways: the EV your decisions lose against the solver
// (the preflop chart grades every hand; after the flop, the hands you analyzed in the Hands tab)
// and how many hands you play (VPIP, PFR), the usual first sign of tilt. Pure functions;
// tiltview.js draws the tab.
//
// Your rules (a stop-loss, the longest session you want to play, the pot that counts as big) and
// the Live tab's warnings are in tiltrules.js, which the Live tab loads without this module.

import { handSessions, allInLuck } from "./bankroll.js";
import { handFacts } from "./opponents.js";
import { RULES, cleanRules, hoursLabel } from "./tiltrules.js";

export { STORE, RULES, cleanRules, loadTilt, saveTilt, hoursLabel, liveWarnings } from "./tiltrules.js";

/** A bad beat: all in as a 60% favorite or better, and lost 20bb or more. */
export const BEAT = { equity: 0.6, min: 20 };
export const MIN_HANDS = 50; // a comparison needs this many graded hands on each side
export const MIN_POST = 15; // and this many analyzed hands to compare play after the flop
export const MIN_SESSION = 30; // a session needs this many graded hands to get a grade
const Z = 2; // how sure "worse" or "better" must be: about 95%
const Z_SESSION = 1.65; // a session's grade: about 90% two-sided
const HOUR = 60;

const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;

// ---- Your hands, session by session --------------------------------------------------------------

/**
 * Your imported hands grouped into sessions the way the Bankroll tab groups them (hands at one
 * site less than 30 minutes apart; logged live sessions are left out, since only the hands worth a
 * look get logged there). Oldest first, hands in the order played: [{id, site, t, end, mins, label,
 * bb, cur, netBb, hands: [hand]}]. A hand: {key, t, i (its number in the session, from 0), mins
 * (since the session started), net (bb), before (the session's result before it, bb), vpip, pfr,
 * graded (a preflop decision was graded), pre (EV lost preflop, bb), post (EV lost after the flop,
 * bb, or null when the hand wasn't analyzed), cards, pos, beat (the all-in, when it was a bad
 * beat)}.
 */
export function sessionsOf(rows, { luck = allInLuck } = {}) {
  return handSessions(rows, { luck: () => null }).reverse().map((s) => {
    let before = 0;
    const hands = s.rows.map((r, i) => {
      const h = r.hand;
      const me = handFacts(h).get(h.hero);
      const out = {
        key: h.key, t: h.t, i, mins: (h.t - s.t) / 60000, net: h.net, before: r2(before),
        vpip: !!me?.vpip, pfr: !!me?.pfr, graded: (r.pre?.decisions || []).some((d) => d.graded),
        pre: r.sum?.lossPre || 0, post: r.post ? r.sum?.lossPost || 0 : null, cards: h.cards, pos: r.sum?.pos || me?.pos || "?",
      };
      before += h.net;
      if (h.net <= -BEAT.min) {
        const l = luck(h);
        if (l && l.equity >= BEAT.equity && l.actual < 0) out.beat = { equity: l.equity, street: l.street, lost: -l.actual };
      }
      return out;
    });
    return { id: s.id, site: s.site, t: s.t, end: s.end, mins: s.mins, label: s.label, bb: s.bb, cur: s.cur, netBb: s.netBb, hands };
  });
}

/**
 * What you were going through at each hand of a session, by your rules: [{afterLoss, afterBeat,
 * afterWin, stuck, late}]. After a big pot means one of the next `after` hands of the session. A
 * bad beat counts as a bad beat, not as a big loss too, so the two can be told apart.
 */
export function statesOf(session, rules = RULES) {
  let loss = -Infinity;
  let beat = -Infinity;
  let win = -Infinity;
  return session.hands.map((h, i) => {
    const st = {
      afterLoss: i - loss <= rules.after,
      afterBeat: i - beat <= rules.after,
      afterWin: i - win <= rules.after,
      stuck: h.before <= -rules.stopLoss * 100,
      late: h.mins >= rules.maxHours * HOUR,
    };
    if (h.beat) beat = i;
    else if (h.net <= -rules.bigPot) loss = i;
    if (h.net >= rules.bigPot) win = i;
    return st;
  });
}

export const STATES = ["afterLoss", "afterBeat", "afterWin", "stuck", "late"];
const inState = (st) => STATES.some((k) => st[k]);

// ---- Measuring a group of hands --------------------------------------------------------------------

function meanSd(xs) {
  if (!xs.length) return { mean: 0, sd: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const v = xs.length > 1 ? xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1) : 0;
  return { mean, sd: Math.sqrt(v) };
}

/**
 * How you played some hands: {n, vpip, pfr (shares), graded, pre (EV lost preflop per 100 graded
 * hands), preSd (per hand, bb), analyzed, post (EV lost after the flop per 100 analyzed hands, or
 * null), postSd, net (bb won per 100 hands)}.
 */
export function statsOf(hands) {
  const n = hands.length;
  const graded = hands.filter((h) => h.graded);
  const analyzed = hands.filter((h) => h.post != null);
  const pre = meanSd(graded.map((h) => h.pre));
  const post = meanSd(analyzed.map((h) => h.post));
  return {
    n,
    vpip: n ? hands.filter((h) => h.vpip).length / n : 0,
    pfr: n ? hands.filter((h) => h.pfr).length / n : 0,
    graded: graded.length,
    pre: pre.mean * 100,
    preSd: pre.sd,
    analyzed: analyzed.length,
    post: analyzed.length ? post.mean * 100 : null,
    postSd: post.sd,
    net: n ? (hands.reduce((t, h) => t + h.net, 0) / n) * 100 : 0,
  };
}

/** Two means' difference over its standard error (Welch). */
function zMeans(m1, sd1, n1, m2, sd2, n2) {
  const se = Math.sqrt((sd1 * sd1) / n1 + (sd2 * sd2) / n2);
  return se > 0 ? (m1 - m2) / se : 0;
}

/** Two shares' difference over its standard error (pooled). */
function zShares(p1, n1, p2, n2) {
  const p = (p1 * n1 + p2 * n2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  return se > 0 ? (p1 - p2) / se : 0;
}

/**
 * How a group of hands compares with your usual play: {verdict: "few" | "worse" | "better" |
 * "same", pre: diff in bb/100 or null, post, vpip (diff in points), looser, tighter, zPre, zPost,
 * zVpip}. "worse" means more EV lost preflop or after the flop than chance explains (and by enough
 * to matter: half a big blind per 100 hands and 15% of your usual), or playing more hands.
 */
export function compare(g, base) {
  if (g.graded < MIN_HANDS || base.graded < MIN_HANDS) return { verdict: "few" };
  const postOk = g.analyzed >= MIN_POST && base.analyzed >= MIN_POST;
  return judge({
    pre: g.pre - base.pre,
    zPre: zMeans(g.pre / 100, g.preSd, g.graded, base.pre / 100, base.preSd, base.graded),
    vpip: g.vpip - base.vpip,
    zVpip: zShares(g.vpip, g.n, base.vpip, base.n),
    post: postOk ? g.post - base.post : null,
    zPost: postOk ? zMeans(g.post / 100, g.postSd, g.analyzed, base.post / 100, base.postSd, base.analyzed) : 0,
  }, base);
}

/**
 * The verdict on some differences from your usual play ({pre, zPre, vpip, zVpip, post or null,
 * zPost}, EV in bb/100 and VPIP as a share): the same fields with {verdict, looser, tighter,
 * worsePre, worsePost, betterPre, betterPost}.
 */
export function judge(d, base) {
  const matters = (x, b) => Math.abs(x) >= Math.max(0.5, 0.15 * Math.abs(b));
  const postOk = d.post != null && base.post != null;
  const worsePre = d.zPre >= Z && matters(d.pre, base.pre);
  const worsePost = postOk && d.zPost >= Z && matters(d.post, base.post);
  const looser = d.zVpip >= Z && d.vpip >= 0.03;
  const tighter = d.zVpip <= -Z && d.vpip <= -0.03;
  const betterPre = d.zPre <= -Z && matters(d.pre, base.pre);
  const betterPost = postOk && d.zPost <= -Z && matters(d.post, base.post);
  const verdict = worsePre || worsePost || looser ? "worse" : betterPre || betterPost ? "better" : "same";
  return { ...d, verdict, looser, tighter, worsePre, worsePost, betterPre, betterPost };
}

/**
 * Least squares with robust (HC1) standard errors: y ≈ X·beta. Returns {beta, se} or null when
 * the columns of X don't stand apart (a state no hand is in, or two states always together).
 */
export function ols(X, y) {
  const n = X.length;
  const k = X[0]?.length || 0;
  if (n <= k) return null;
  const xtx = Array.from({ length: k }, () => new Array(k).fill(0));
  const xty = new Array(k).fill(0);
  for (let i = 0; i < n; i++) {
    const x = X[i];
    for (let a = 0; a < k; a++) {
      if (!x[a]) continue;
      xty[a] += x[a] * y[i];
      for (let b = 0; b < k; b++) xtx[a][b] += x[a] * x[b];
    }
  }
  const inv = invert(xtx);
  if (!inv) return null;
  const beta = inv.map((row) => row.reduce((t, v, j) => t + v * xty[j], 0));
  const meat = Array.from({ length: k }, () => new Array(k).fill(0));
  for (let i = 0; i < n; i++) {
    const x = X[i];
    const e = y[i] - x.reduce((t, v, j) => t + v * beta[j], 0);
    for (let a = 0; a < k; a++) {
      if (!x[a]) continue;
      for (let b = 0; b < k; b++) meat[a][b] += e * e * x[a] * x[b];
    }
  }
  const scale = n / (n - k);
  const se = inv.map((row, a) => {
    // (inv · meat · inv)[a][a]
    let v = 0;
    for (let b = 0; b < k; b++) for (let c = 0; c < k; c++) v += row[b] * meat[b][c] * inv[c][a];
    return Math.sqrt(Math.max(0, v * scale));
  });
  return { beta, se };
}

/** A small matrix's inverse (Gauss-Jordan with pivoting), or null if it has none. */
function invert(m) {
  const k = m.length;
  const a = m.map((row, i) => [...row, ...Array.from({ length: k }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < k; c++) {
    let p = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    if (Math.abs(a[p][c]) < 1e-9) return null;
    [a[c], a[p]] = [a[p], a[c]];
    const d = a[c][c];
    for (let j = 0; j < 2 * k; j++) a[c][j] /= d;
    for (let r = 0; r < k; r++) {
      if (r === c || !a[r][c]) continue;
      const f = a[r][c];
      for (let j = 0; j < 2 * k; j++) a[r][j] -= f * a[c][j];
    }
  }
  return a.map((row) => row.slice(k));
}

/**
 * Each state's own effect on how you play, with the others taken out: hands can be in two states
 * at once (a big loss leaves you stuck; long sessions see more big pots), so comparing each state's
 * hands with your usual play would blame one state for another's. A regression of each measure on
 * all the states at once gives each its own share. Returns {id: {pre, zPre, vpip, zVpip, post,
 * zPost}} (EV in bb/100, VPIP as a share; post null without enough analyzed hands), or null for a
 * state the fit can't separate (too few hands in it).
 */
export function stateEffects(flat, ids = STATES) {
  const fit = (rows, value, unit, min) => {
    const cols = ids.filter((id) => rows.filter((x) => x.st[id]).length >= min);
    const res = cols.length && rows.length > cols.length + 1
      ? ols(rows.map((x) => [1, ...cols.map((id) => (x.st[id] ? 1 : 0))]), rows.map((x) => value(x.h)))
      : null;
    const out = {};
    if (res) cols.forEach((id, j) => {
      out[id] = { d: res.beta[j + 1] * unit, z: res.se[j + 1] > 0 ? res.beta[j + 1] / res.se[j + 1] : 0 };
    });
    return out;
  };
  const graded = flat.filter((x) => x.h.graded);
  const pre = fit(graded, (h) => h.pre, 100, 10);
  const vpip = fit(flat, (h) => (h.vpip ? 1 : 0), 1, 10);
  const post = fit(flat.filter((x) => x.h.post != null), (h) => h.post, 100, MIN_POST);
  return Object.fromEntries(ids.map((id) => [id, pre[id] && vpip[id] ? {
    pre: pre[id].d, zPre: pre[id].z, vpip: vpip[id].d, zVpip: vpip[id].z,
    post: post[id]?.d ?? null, zPost: post[id]?.z ?? 0,
  } : null]));
}

// ---- The report --------------------------------------------------------------------------------

/** The states a report compares with your usual play, with their labels by your rules. */
export function stateLabels(rules = RULES) {
  const hands = `the next ${rules.after} hands`;
  const buyins = `${rules.stopLoss} buy-in${rules.stopLoss === 1 ? "" : "s"}`;
  return {
    afterLoss: { label: `After losing a pot of ${rules.bigPot}bb or more`, detail: hands, when: `For ${rules.after} hands after losing a pot of ${rules.bigPot}bb or more` },
    afterBeat: { label: "After a bad beat", detail: `${hands} after losing ${BEAT.min}bb or more all in as a ${Math.round(BEAT.equity * 100)}% favorite`, when: `For ${rules.after} hands after a bad beat` },
    afterWin: { label: `After winning a pot of ${rules.bigPot}bb or more`, detail: hands, when: `For ${rules.after} hands after winning a pot of ${rules.bigPot}bb or more` },
    stuck: { label: `Stuck ${buyins} or more`, detail: `down ${rules.stopLoss * 100}bb or more in the session`, when: `When you're stuck ${buyins} or more` },
    late: { label: `Past ${hoursLabel(rules.maxHours)} in a session`, detail: "your longest session by your rules", when: `Past ${hoursLabel(rules.maxHours)} into a session` },
  };
}

const HOURS = [[0, 1], [1, 2], [2, 3], [3, 4], [4, Infinity]];
const TIMES = [["morning", "Morning", 6, 12], ["afternoon", "Afternoon", 12, 18], ["evening", "Evening", 18, 24], ["night", "Night", 0, 6]];

/**
 * Everything the tab shows for some sessions (from sessionsOf), by your rules:
 *   hands, sessions: [{...session, stats, grade, z, states, triggers}] newest first,
 *   base (your usual play: the hands in none of the states), states: [{id, label, detail, stats,
 *   cmp, cost, own}], cost (bb: what playing worse in the states cost), hours: [{from, to, stats,
 *   cmp}], drop ({hours, before, after, cmp} or null), times: [{id, label, stats, cmp}], all
 *   (stats of every hand).
 */
export function tiltReport(sessions, rules = RULES) {
  rules = cleanRules(rules);
  const marked = sessions.map((s) => ({ s, states: statesOf(s, rules) }));
  const flat = marked.flatMap(({ s, states }) => s.hands.map((h, i) => ({ h, st: states[i] })));
  const hands = flat.map((x) => x.h);
  const all = statsOf(hands);
  const baseHands = flat.filter((x) => !inState(x.st)).map((x) => x.h);
  const base = statsOf(baseHands);
  const labels = stateLabels(rules);

  // Each state's own effect, from one fit of all of them (stateEffects), judged like any
  // difference; a state the fit can't separate falls back to its hands against your usual play.
  const effects = stateEffects(flat);
  const states = STATES.map((id) => {
    const stats = statsOf(flat.filter((x) => x.st[id]).map((x) => x.h));
    const e = effects[id];
    const enough = stats.graded >= MIN_HANDS && base.graded >= MIN_HANDS;
    const cmp = !enough ? { verdict: "few" } : e ? judge({ ...e, post: base.analyzed >= MIN_POST ? e.post : null }, base) : compare(stats, base);
    // What playing worse there cost: the state's own extra EV lost, over its hands.
    const cost = cmp.verdict === "worse"
      ? r1(Math.max(0, cmp.pre) / 100 * stats.graded + (cmp.post != null ? Math.max(0, cmp.post) / 100 * stats.analyzed : 0))
      : 0;
    return { id, ...labels[id], stats, cmp, cost, own: !!e };
  });

  // Hours into a session, each against all your other hands.
  const hours = HOURS.map(([from, to]) => {
    const inside = hands.filter((h) => h.mins >= from * HOUR && h.mins < to * HOUR);
    const rest = hands.filter((h) => !(h.mins >= from * HOUR && h.mins < to * HOUR));
    const stats = statsOf(inside);
    return { from, to, stats, cmp: compare(stats, statsOf(rest)) };
  });
  const times = TIMES.map(([id, label, from, to]) => {
    const at = (h) => {
      const hr = new Date(h.t).getHours();
      return hr >= from && hr < to;
    };
    const stats = statsOf(hands.filter(at));
    return { id, label, from, to, stats, cmp: compare(stats, statsOf(hands.filter((h) => !at(h)))) };
  });

  // Sessions: graded against your play in every session, with the pooled spread of a hand's EV
  // lost (one session's own spread is too rough to judge it by).
  const spread = all.preSd;
  const graded = marked.map(({ s, states: st }) => {
    const stats = statsOf(s.hands);
    let grade = null;
    let z = null;
    if (stats.graded >= MIN_SESSION && spread > 0) {
      z = ((stats.pre - all.pre) / 100) / (spread / Math.sqrt(stats.graded));
      grade = z >= Z_SESSION ? "C" : z <= -Z_SESSION ? "A" : "B";
    }
    const triggers = s.hands.map((h, i) => ({ h, i })).filter(({ h }) => h.net <= -rules.bigPot || h.net >= rules.bigPot || h.beat)
      .map(({ h, i }) => ({ i, key: h.key, t: h.t, net: h.net, kind: h.beat ? "beat" : h.net < 0 ? "loss" : "win" }));
    return { ...s, stats, grade, z, states: st, triggers };
  }).reverse();

  return { rules, hands: hands.length, all, base, states, cost: r1(states.reduce((t, s) => t + s.cost, 0)), hours, drop: dropAfter(hands), times, sessions: graded };
}

/**
 * The hour of a session after which you play worse, if there is one: of the whole hours H from 1
 * to 5 where your hands from H hours on are worse than your hands before it (with enough of both),
 * the one where the change is clearest. {hours, before, after, cmp} or null.
 */
export function dropAfter(hands) {
  let best = null;
  for (let hrs = 1; hrs <= 5; hrs++) {
    const before = statsOf(hands.filter((h) => h.mins < hrs * HOUR));
    const after = statsOf(hands.filter((h) => h.mins >= hrs * HOUR));
    if (after.graded < MIN_HANDS) break;
    const cmp = compare(after, before);
    if (cmp.verdict !== "worse") continue;
    const z = Math.max(cmp.worsePre ? cmp.zPre : 0, cmp.looser ? cmp.zVpip : 0, cmp.worsePost ? cmp.zPost : 0);
    if (!best || z > best.z) best = { hours: hrs, before, after, cmp, z };
  }
  if (!best) return null;
  const { z: _z, ...out } = best;
  return out;
}

/**
 * Your own read of your sessions (the tags you give them in this tab or the Bankroll tab) against
 * the solver's: for each tag, the hands of the sessions with it against the hands of the sessions
 * without it. [{tag, sessions, stats, rest, cmp, grades: {A, B, C}}], the most used first.
 * `notes` are the Bankroll tab's notes by session id.
 */
export function tagReport(report, notes = {}) {
  const tagged = new Map();
  for (const s of report.sessions) for (const tag of notes[s.id]?.tags || []) {
    if (!tagged.has(tag)) tagged.set(tag, []);
    tagged.get(tag).push(s);
  }
  return [...tagged].map(([tag, list]) => {
    const ids = new Set(list.map((s) => s.id));
    const stats = statsOf(list.flatMap((s) => s.hands));
    const rest = statsOf(report.sessions.filter((s) => !ids.has(s.id)).flatMap((s) => s.hands));
    const grades = { A: 0, B: 0, C: 0 };
    for (const s of list) if (s.grade) grades[s.grade]++;
    return { tag, sessions: list.length, stats, rest, cmp: compare(stats, rest), grades };
  }).sort((a, b) => b.sessions - a.sessions || a.tag.localeCompare(b.tag));
}

/**
 * What the Live tab can quote when a session breaks your rules, kept from the last report so the
 * Live tab doesn't need your hands: {t, afterLoss: {vpip, pre, baseVpip, basePre, looser} when you
 * play worse after a big loss (your play in those hands and your usual play), drop: {hours} when
 * your play drops late in sessions}.
 */
export function findingsOf(report, now = Date.now()) {
  const loss = report.states.find((s) => s.id === "afterLoss");
  const out = { t: now };
  if (loss?.cmp.verdict === "worse") {
    out.afterLoss = { vpip: r2(loss.stats.vpip), pre: r1(loss.stats.pre), baseVpip: r2(report.base.vpip), basePre: r1(report.base.pre), looser: !!loss.cmp.looser };
  }
  if (report.drop) out.drop = { hours: report.drop.hours };
  return out;
}
