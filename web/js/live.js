// Live session mode: the session you're playing at a real table, the hands you log between
// hands in a few taps, and the hand histories they turn into, which the Hands tab reads like any
// site's (so they're graded, analyzed and drilled the same way) and which you can send to your
// computer. Pure logic, no DOM: liveview.js draws the tab.
//
// A session (localStorage pokertrainer.live.v1, `active`):
//   {id, t (start, ms), sb, bb, cur, venue, seats (players at the table), straddle (money, 0 for
//    none), rake: {rate, cap, drop} (cap and drop in money, taken when a flop is seen),
//    buyins: [{t, amount}], stack, notes: [{t, text}], hands: [{key, log}], quiet (the Tilt tab's
//    warnings you hid, tiltrules.js)}
// A hand being logged (a "log"), replayed from the start after every tap so undo is just a pop:
//   {n (players), hero (position index, UTG first), cards ("AhKd"), stacks: {hero, others},
//    names: {position: name}, actions: [{p, kind, to}], board: ["Ks", ...], shown: {p: combo},
//    result: null | {winners: [p, ...]}, note, tags: [], t}
// Amounts are money, like the chips on the table.

import { idsOf, scoreIds } from "./handeval.js";
import { holeString } from "./hhparse.js";

export const STORE = "pokertrainer.live.v1";
export const STREET_NAMES = ["preflop", "flop", "turn", "river"];
export const TAGS = ["Review", "Tough spot", "Big pot", "Bluff", "Hero call", "Cooler", "Bad beat", "Misplayed"];
/** Rake as card rooms often take it: a share of the pot up to a cap, plus a promotion drop. */
export const RAKES = [
  ["none", "No rake", { rate: 0, cap: 0, drop: 0 }],
  ["10-5", "10% up to $5", { rate: 0.1, cap: 5, drop: 0 }],
  ["10-5-1", "10% up to $5, $1 promo drop", { rate: 0.1, cap: 5, drop: 1 }],
  ["10-6", "10% up to $6", { rate: 0.1, cap: 6, drop: 0 }],
  ["5-3", "5% up to $3", { rate: 0.05, cap: 3, drop: 0 }],
];
const HANDS_AN_HOUR = 30; // a live table deals about this many hands an hour

const r2 = (x) => Math.round(x * 100) / 100;
const RANKS = "23456789TJQKA";
const SUITS = "cdhs";

// ---- The table ---------------------------------------------------------------------------------

/**
 * The positions at a table of `n` players (2 to 10) in preflop order, first to act first:
 * 9 players are UTG, UTG+1, UTG+2, LJ, HJ, CO, BTN, SB, BB. Heads-up is the BTN (who posts the
 * small blind) and the BB.
 */
export function seatNames(n) {
  n = clampSeats(n);
  if (n === 2) return ["BTN", "BB"];
  const six = ["UTG", "HJ", "CO", "BTN", "SB", "BB"];
  if (n <= 6) return six.slice(6 - n); // 5-handed starts at the HJ, as the six-max charts grade it
  const late = ["LJ", "HJ", "CO", "BTN", "SB", "BB"];
  const early = n - 6; // seats before the LJ
  return [...Array.from({ length: early }, (_, i) => (i === 0 ? "UTG" : `UTG+${i}`)), ...late];
}

/** Positions by preflop order index, and the order players act in on each street. */
function orderOf(n, street, straddle) {
  const idx = Array.from({ length: n }, (_, i) => i);
  if (n === 2) return street === 0 ? [0, 1] : [1, 0]; // heads-up: the button acts first preflop
  if (street === 0) return straddle && n > 3 ? [...idx.slice(1), 0] : idx;
  return [n - 2, n - 1, ...idx.slice(0, n - 2)]; // SB, BB, then UTG on to the BTN
}

/** The six-max chart seat a position is graded as: the last six seats of any table, or null. */
export function chartSeatOf(n, p) {
  const fromEnd = n - 1 - p; // 0 = BB
  if (n === 2) return p === 0 ? 3 : 5;
  return fromEnd <= 5 ? 5 - fromEnd : null;
}

// ---- Sessions ----------------------------------------------------------------------------------

export function uid() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** A new session. Stakes {sb, bb, cur}; buy-in in money. */
export function newSession({ sb, bb, cur = "$", buyin, venue = "", seats = 9, straddle = 0, rake = RAKES[0][2], t = Date.now() }) {
  return {
    id: uid(), t, sb: +sb, bb: +bb, cur, venue: String(venue).slice(0, 60), seats: clampSeats(seats), straddle: Math.max(0, +straddle || 0),
    rake: { rate: +rake.rate || 0, cap: +rake.cap || 0, drop: +rake.drop || 0 }, buyins: [{ t, amount: +buyin }], stack: +buyin, notes: [], hands: [],
  };
}

const clampSeats = (n) => Math.max(2, Math.min(10, Math.round(+n) || 9));

/** Everything you've put on the table this session. */
export const boughtIn = (s) => r2(s.buyins.reduce((t, b) => t + b.amount, 0));

/** Your result so far: the stack in front of you against what you bought in for. */
export const sessionNet = (s) => r2(s.stack - boughtIn(s));

/** Minutes since the session started. */
export const sessionMinutes = (s, now = Date.now()) => Math.max(0, (now - s.t) / 60000);

/** A rebuy or add-on: the stack and the buy-ins both go up. */
export function addBuyin(s, amount, t = Date.now()) {
  if (!(amount > 0)) return s;
  return { ...s, buyins: [...s.buyins, { t, amount: r2(amount) }], stack: r2(s.stack + amount) };
}

/** "UTG straddle $4", "10% up to $5": the session's game in a few words. */
export function gameText(s) {
  const f = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(2));
  const parts = [`${s.cur}${f(s.sb)}/${s.cur}${f(s.bb)}`];
  if (s.straddle > 0) parts.push(`${s.cur}${f(s.straddle)} straddle`);
  parts.push(`${s.seats}-handed`);
  return parts.join(", ");
}

/** How many hands the session has had, about, from its length. */
export const handsEstimate = (s, now = Date.now()) => Math.round((sessionMinutes(s, now) / 60) * HANDS_AN_HOUR);

/**
 * The finished session as a logged session of the Bankroll tab (bankroll.js cleanSession's
 * shape), with the same id so the hands you logged in it stay attached to it.
 */
export function toBankroll(s, { cashout, hands = 0, tags = [], note = "", end = Date.now() }) {
  return {
    id: s.id, t: s.t, mins: Math.round(sessionMinutes(s, end)), venue: "live", site: s.venue, sb: s.sb, bb: s.bb, cur: s.cur,
    buyin: boughtIn(s), cashout: +cashout, hands: Math.max(0, Math.round(+hands || 0)), tags, note,
  };
}

export function loadLive(storage = globalThis.localStorage) {
  try {
    const d = JSON.parse(storage?.getItem(STORE) || "null");
    if (!d || typeof d !== "object") return { active: null, draft: null, prefs: {} };
    const ok = d.active && typeof d.active === "object" && d.active.bb > 0 && Array.isArray(d.active.buyins);
    return { active: ok ? { notes: [], hands: [], ...d.active } : null, draft: d.draft && typeof d.draft === "object" ? d.draft : null, prefs: d.prefs || {} };
  } catch {
    return { active: null, draft: null, prefs: {} };
  }
}

export function saveLive(data, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

// ---- Logging a hand ----------------------------------------------------------------------------

/** A hand to log, for the hero at position `hero` with `cards`, everyone else as deep as you unless told. */
export function newLog(session, { hero, cards = "", heroStack = session.stack, othersStack = null, t = Date.now() } = {}) {
  return {
    n: session.seats, hero, cards, stacks: { hero: r2(heroStack), others: r2(othersStack ?? heroStack) }, names: {},
    actions: [], board: [], shown: {}, result: null, note: "", tags: [], t,
    sb: session.sb, bb: session.bb, straddle: session.straddle, cur: session.cur,
  };
}

/**
 * Plays a log's actions through the rules of the game: who is in, what each has put in, the pot,
 * whose turn it is and what they can do. Throws on an action that isn't legal there, so a bad
 * tap can't save a hand that never could have happened.
 *
 * {street, players: [{p, name, stack (behind), total (in the pot), street (this street), folded,
 *  allin, acted}], pot, bet, minRaise, toAct (p or null), needBoard (cards to deal before the next
 *  action), over (no more decisions), showdown (more than one player left at the end), lines}
 */
export function replay(log) {
  const n = log.n;
  const names = seatNames(n);
  const players = names.map((name, p) => {
    const stack = p === log.hero ? log.stacks.hero : log.stacks[`p${p}`] ?? log.stacks.others;
    return { p, name, stack: r2(stack), total: 0, street: 0, folded: false, allin: false, acted: false, voluntary: false };
  });
  const posts = [];
  const post = (p, amount, kind) => {
    const pl = players[p];
    const x = r2(Math.min(pl.stack, amount));
    pl.stack = r2(pl.stack - x);
    pl.street = r2(pl.street + x);
    pl.total = r2(pl.total + x);
    if (pl.stack <= 0) pl.allin = true;
    posts.push({ p, kind, amount: x });
  };
  if (n === 2) {
    post(0, log.sb, "sb");
    post(1, log.bb, "bb");
  } else {
    post(n - 2, log.sb, "sb");
    post(n - 1, log.bb, "bb");
    if (log.straddle > 0 && n > 3) post(0, log.straddle, "straddle");
  }
  let street = 0;
  let bet = Math.max(...players.map((pl) => pl.street));
  // A straddle is a blind raise: a raise over it is at least the straddle again (to twice it).
  let minRaise = log.straddle > 0 && n > 3 ? Math.max(log.bb, log.straddle) : log.bb;
  let order = orderOf(n, 0, log.straddle > 0);
  let last = -1; // index in `order` of the last player to act
  const lines = [{ street: 0, posts }];
  const live = () => players.filter((pl) => !pl.folded);
  const canAct = (pl) => !pl.folded && !pl.allin;
  const needs = (pl) => canAct(pl) && (!pl.acted || pl.street < bet);

  function nextToAct() {
    if (live().length <= 1) return null;
    for (let k = 1; k <= order.length; k++) {
      const pl = players[order[(last + k + order.length) % order.length]];
      if (needs(pl)) return pl.p;
    }
    return null;
  }

  let toAct = nextToAct();
  let boardShown = 0; // board cards the streets so far needed
  let runout = false;
  for (const a of log.actions) {
    if (toAct === null) throw new Error("Nobody is left to act.");
    if (street >= 1 && log.board.length < street + 2) throw new Error(`Deal the ${STREET_NAMES[street]} first.`);
    if (a.p !== toAct) throw new Error(`It's ${names[toAct]}'s turn, not ${names[a.p]}'s.`);
    const pl = players[a.p];
    const toCall = r2(bet - pl.street);
    let line;
    if (a.kind === "fold") {
      pl.folded = true;
      line = { p: a.p, kind: "fold" };
    } else if (a.kind === "check") {
      if (toCall > 0.001) throw new Error(`${pl.name} can't check facing a bet.`);
      line = { p: a.p, kind: "check" };
    } else if (a.kind === "call") {
      if (toCall <= 0.001) throw new Error(`${pl.name} has nothing to call.`);
      const x = r2(Math.min(toCall, pl.stack));
      pl.stack = r2(pl.stack - x);
      pl.street = r2(pl.street + x);
      pl.total = r2(pl.total + x);
      if (pl.stack <= 0.001) pl.allin = true;
      pl.voluntary = true;
      line = { p: a.p, kind: "call", amount: x, allin: pl.allin };
    } else if (a.kind === "bet" || a.kind === "raise") {
      const to = r2(Math.min(+a.to, pl.street + pl.stack));
      if (!(to > bet + 0.001)) throw new Error(`A raise has to be more than ${r2(bet)}.`);
      const add = r2(to - pl.street);
      const raiseBy = r2(to - bet);
      pl.stack = r2(pl.stack - add);
      pl.street = to;
      pl.total = r2(pl.total + add);
      if (pl.stack <= 0.001) pl.allin = true;
      const kind = bet > 0.001 ? "raise" : "bet";
      // A raise smaller than the last one (an all-in for less) doesn't reopen the betting.
      const full = raiseBy >= minRaise - 0.001;
      if (full) {
        minRaise = Math.max(minRaise, raiseBy);
        for (const o of players) if (o !== pl) o.acted = false;
      }
      line = { p: a.p, kind, amount: add, to, by: raiseBy, allin: pl.allin };
      bet = to;
      pl.voluntary = true;
    } else {
      throw new Error(`Unknown action ${a.kind}.`);
    }
    pl.acted = true;
    lines.push({ street, ...line });
    last = order.indexOf(a.p);
    toAct = nextToAct();
    // The street is over: everyone still in has matched the bet (or is all-in).
    if (toAct === null && live().length > 1 && street < 3) {
      const able = live().filter(canAct);
      street += 1;
      for (const o of players) {
        o.street = 0;
        o.acted = false;
      }
      bet = 0;
      minRaise = log.bb;
      order = orderOf(n, street, log.straddle > 0);
      last = -1;
      boardShown = street + 2;
      // With one player or none able to bet, the rest of the board just comes.
      if (able.length <= 1) {
        runout = true;
        toAct = null;
        continue;
      }
      toAct = nextToAct();
    }
  }
  // Returns any uncalled part of the last bet: what no one else matched.
  const pot = r2(players.reduce((t, pl) => t + pl.total, 0));
  const over = toAct === null;
  const showdown = over && live().length > 1;
  const needBoard = Math.max(0, (showdown ? 5 : boardShown) - log.board.length);
  return { street, players, pot, bet, minRaise, toAct, needBoard, over, showdown, runout, lines, names, toCall: toAct === null ? 0 : r2(bet - players[toAct].street) };
}

/**
 * The legal actions for whoever is to act: facing a bet, fold, call and raise; otherwise check
 * and bet. A bet or raise has {min, max} (totals for the street); a call has its amount.
 */
export function options(log, st = replay(log)) {
  if (st.toAct === null || st.needBoard > 0) return [];
  const pl = st.players[st.toAct];
  const out = [];
  if (st.toCall > 0.001) {
    out.push({ kind: "fold" });
    out.push({ kind: "call", amount: r2(Math.min(st.toCall, pl.stack)), allin: pl.stack <= st.toCall + 0.001 });
  } else {
    out.push({ kind: "check" });
  }
  const max = r2(pl.street + pl.stack);
  if (max > st.bet + 0.001 && someoneCanCall(st, pl)) {
    out.push({ kind: st.bet > 0.001 ? "raise" : "bet", min: r2(Math.min(max, st.bet + Math.max(st.minRaise, log.bb))), max });
  }
  return out;
}

/** Whether a bet or raise could still be called by anyone (not when everyone else is all-in). */
function someoneCanCall(st, pl) {
  return st.players.some((o) => o !== pl && !o.folded && !o.allin);
}

/** Round to the chips on the table: $1 at most stakes, $5 once the big blind is $10 or more. */
export function chipUnit(bb) {
  if (bb >= 10) return 5;
  if (bb >= 1) return 1;
  return 0.05;
}

const roundTo = (x, unit) => r2(Math.round(x / unit) * unit);

/**
 * Size buttons for a bet or raise: [{to, label, hint}], each a total for the street. Preflop the
 * opens are in big blinds and raises in times the bet before; after the flop bets are shares of
 * the pot and raises times the bet. All-in is always last.
 */
export function sizeChoices(log, st = replay(log)) {
  const opt = options(log, st).find((o) => o.kind === "bet" || o.kind === "raise");
  if (!opt) return [];
  const pl = st.players[st.toAct];
  const unit = chipUnit(log.bb);
  const out = [];
  const add = (to, label, hint = "") => {
    const v = roundTo(Math.min(opt.max, Math.max(opt.min, to)), unit);
    const clamped = Math.min(opt.max, Math.max(opt.min, v));
    if (clamped >= opt.max - 0.001) return; // all-in gets its own button
    if (out.some((o) => Math.abs(o.to - clamped) < 0.001)) return;
    out.push({ to: r2(clamped), label, hint });
  };
  const raises = st.lines.filter((l) => l.street === st.street && (l.kind === "bet" || l.kind === "raise")).length;
  if (st.street === 0) {
    if (raises === 0) {
      const base = log.straddle > 0 ? log.straddle : log.bb;
      const limpers = st.players.filter((o) => o.voluntary && !o.folded).length;
      for (const x of [2, 2.5, 3, 4, 5, 6]) add(base * x + limpers * base, `${x}×`, limpers ? `${x}× plus ${limpers} limper${limpers > 1 ? "s" : ""}` : `${x}× the ${log.straddle > 0 ? "straddle" : "big blind"}`);
    } else {
      const callers = st.players.filter((o) => !o.folded && o.p !== pl.p && o.street >= st.bet - 0.001 && o.voluntary).length - 1;
      const xs = raises >= 2 ? [2.2, 2.5, 3] : [3, 3.5, 4, 5];
      for (const x of xs) add(st.bet * x + Math.max(0, callers) * st.bet, `${x}×`, `${x}× the raise${callers > 0 ? `, plus ${callers} caller${callers > 1 ? "s" : ""}` : ""}`);
    }
  } else if (raises === 0) {
    for (const f of [0.25, 0.33, 0.5, 0.66, 0.75, 1, 1.5]) add(st.pot * f, `${Math.round(f * 100)}%`, `${Math.round(f * 100)}% of the pot`);
  } else {
    for (const x of [2.5, 3, 4]) add(st.bet * x, `${x}×`, `${x}× the bet`);
  }
  out.push({ to: opt.max, label: "All-in", hint: "everything", allin: true });
  return out;
}

/** The log with one more action (checked: throws if it isn't legal). */
export function act(log, action) {
  const next = { ...log, actions: [...log.actions, { p: action.p ?? replay(log).toAct, kind: action.kind, ...(action.to != null ? { to: r2(action.to) } : {}) }] };
  replay(next);
  return next;
}

/** Folds everyone to act before position `p` (the "folds to the CO" button). */
export function foldTo(log, p) {
  let cur = log;
  for (let guard = 0; guard < 12; guard++) {
    const st = replay(cur);
    if (st.toAct === null || st.toAct === p || st.needBoard > 0) return cur;
    cur = act(cur, { kind: "fold" });
  }
  return cur;
}

/**
 * Folds everyone who hasn't put money in on purpose yet, until the action gets back to someone
 * who has (the opener facing your 3-bet) or the hand ends: "the rest fold".
 */
export function restFold(log) {
  let cur = log;
  for (let guard = 0; guard < 12; guard++) {
    const st = replay(cur);
    if (st.toAct === null || st.needBoard > 0 || st.toAct === cur.hero) return cur;
    const pl = st.players[st.toAct];
    if (pl.voluntary || pl.street >= st.bet - 0.001) return cur;
    cur = act(cur, { kind: "fold" });
  }
  return cur;
}

/**
 * The log without the last thing you entered: the result, else a board card dealt after the
 * last action, else the last action.
 */
export function undo(log) {
  if (log.result) return { ...log, result: null };
  let lastStreet = 0;
  try {
    lastStreet = replay(log).lines.at(-1).street ?? 0;
  } catch {
    lastStreet = 0;
  }
  const dealtBefore = log.actions.length ? (lastStreet === 0 ? 0 : lastStreet + 2) : 0;
  if (log.board.length > dealtBefore) return { ...log, board: log.board.slice(0, -1) };
  if (log.actions.length) return { ...log, actions: log.actions.slice(0, -1) };
  return log;
}

/** Every card that's taken: yours, the board's and the cards shown. */
export function deadCards(log) {
  return new Set([...(log.cards ? [log.cards.slice(0, 2), log.cards.slice(2, 4)] : []), ...log.board, ...Object.values(log.shown).flatMap((c) => [c.slice(0, 2), c.slice(2, 4)])]);
}

export function addBoard(log, card) {
  if (deadCards(log).has(card)) throw new Error(`${card} is already dealt.`);
  if (log.board.length >= 5) throw new Error("The board has five cards.");
  return { ...log, board: [...log.board, card] };
}

/**
 * Who wins at showdown: by the cards when everyone left showed (or you and the one other player
 * did), otherwise null and the log needs a `result`. Returns {winners: [p], auto: true} or null.
 */
export function showdownWinners(log, st = replay(log)) {
  if (!st.showdown || log.board.length < 5) return null;
  const left = st.players.filter((pl) => !pl.folded);
  const cards = (pl) => (pl.p === log.hero ? log.cards : log.shown[pl.p]);
  if (left.some((pl) => !cards(pl))) return null;
  const board = idsOf(log.board.join(""));
  let best = -1;
  let winners = [];
  for (const pl of left) {
    const s = scoreIds([...idsOf(cards(pl)), ...board]);
    if (s > best) {
      best = s;
      winners = [pl.p];
    } else if (s === best) winners.push(pl.p);
  }
  return { winners, auto: true };
}

/**
 * What everyone wins: the pot in layers (side pots when someone was all-in for less), each to
 * its winners among the players who put money into it, less the rake. Returns {pot, rake,
 * uncalled: {p, amount} | null, collected: {p: money}, net: {p: money}}.
 */
export function payout(log, st = replay(log), result = log.result || showdownWinners(log, st)) {
  const players = st.players.map((pl) => ({ ...pl }));
  // The uncalled part of the biggest bet goes back to whoever made it.
  const sorted = players.map((pl) => pl.total).sort((a, b) => b - a);
  let uncalled = null;
  if (sorted.length > 1 && sorted[0] > sorted[1] + 0.001) {
    const top = players.find((pl) => Math.abs(pl.total - sorted[0]) < 0.001);
    uncalled = { p: top.p, amount: r2(sorted[0] - sorted[1]) };
    top.total = r2(top.total - uncalled.amount);
  }
  const pot = r2(players.reduce((t, pl) => t + pl.total, 0));
  const sawFlop = st.lines.some((l) => l.street >= 1) || (st.over && log.board.length >= 3 && st.showdown);
  const rakeCfg = log.rake || { rate: 0, cap: 0, drop: 0 };
  const rake = sawFlop ? r2(Math.min(rakeCfg.cap > 0 ? rakeCfg.cap : Infinity, pot * (rakeCfg.rate || 0)) + (rakeCfg.drop || 0)) : 0;
  const collected = {};
  const left = players.filter((pl) => !pl.folded);
  if (left.length === 1) {
    collected[left[0].p] = r2(pot - Math.min(rake, pot));
  } else if (result?.winners?.length) {
    // Layers: each level of contributions is a pot for the players who reached it.
    const levels = [...new Set(players.map((pl) => pl.total).filter((x) => x > 0))].sort((a, b) => a - b);
    let prev = 0;
    let rakeLeft = Math.min(rake, pot);
    for (const level of levels) {
      const contributors = players.filter((pl) => pl.total >= level - 0.001);
      let amount = r2((level - prev) * contributors.length);
      const take = Math.min(rakeLeft, amount);
      amount = r2(amount - take);
      rakeLeft = r2(rakeLeft - take);
      const eligible = contributors.filter((pl) => !pl.folded);
      let win = eligible.filter((pl) => result.winners.includes(pl.p));
      if (!win.length) win = eligible; // the winners weren't in this side pot: split among who was
      if (win.length) {
        const share = Math.floor((amount / win.length) * 100) / 100;
        win.forEach((pl, i) => (collected[pl.p] = r2((collected[pl.p] || 0) + (i === 0 ? r2(amount - share * (win.length - 1)) : share))));
      }
      prev = level;
    }
  }
  const net = {};
  for (const pl of st.players) net[pl.p] = r2((collected[pl.p] || 0) + (uncalled?.p === pl.p ? uncalled.amount : 0) - pl.total);
  return { pot, rake: Math.min(rake, pot), uncalled, collected, net };
}

/** Whether the log is a whole hand that can be saved: dealt, played out, board in, a winner known. */
export function ready(log) {
  if (!log.cards || log.cards.length !== 4) return { ok: false, why: "Pick your two cards." };
  let st;
  try {
    st = replay(log);
  } catch (e) {
    return { ok: false, why: e.message };
  }
  if (!st.over) return { ok: false, why: `${st.names[st.toAct]} is still to act.` };
  if (st.needBoard > 0 && !(st.showdown && log.result && log.board.length === 0)) {
    return { ok: false, why: `Deal the ${log.board.length < 3 ? "flop" : log.board.length < 4 ? "turn" : "river"}.` };
  }
  if (st.showdown && !log.result?.winners?.length && !showdownWinners(log, st)) return { ok: false, why: "Who won at showdown?" };
  return { ok: true, st };
}

/** A player's name in the hand history: the name you gave them, or their position. */
export function nameOf(log, p) {
  if (p === log.hero) return "Hero";
  const given = String(log.names?.[p] || "").trim().replace(/[:\n\r[\]()]/g, "").slice(0, 30);
  return given && given !== "Hero" ? given : seatNames(log.n)[p];
}

const money = (x, cur) => `${cur}${Number.isInteger(r2(x)) ? r2(x) : r2(x).toFixed(2)}`;
const cardsText = (cards) => cards.join(" ");
const pad = (x) => String(x).padStart(2, "0");

function dateText(t) {
  const d = new Date(t);
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** A hand number from a time: digits only after the L, unique enough for one person's hands. */
export function handId(t = Date.now()) {
  return `L${t}${Math.floor(Math.random() * 90 + 10)}`;
}

/**
 * The hand history of a logged hand, in the PokerStars format the Hands tab reads (with a
 * "Live Hand" header so it's counted as a live hand). Seats run clockwise from the small blind,
 * so the button is the last seat. `id` is the hand number, `session` the session it belongs to.
 */
export function handText(log, { id = handId(log.t), session = null, venue = "" } = {}) {
  const st = replay(log);
  const cur = log.cur || "$";
  const n = log.n;
  const names = st.players.map((pl) => nameOf(log, pl.p));
  const seatNo = (p) => (n === 2 ? (p === 0 ? 2 : 1) : p >= n - 2 ? p - (n - 2) + 1 : p + 3);
  const btnSeat = n === 2 ? 2 : n;
  const res = payout(log, st);
  const lines = [];
  const curCode = cur === "$" ? " USD" : cur === "€" ? " EUR" : cur === "£" ? " GBP" : "";
  lines.push(`Live Hand #${id}: Hold'em No Limit (${money(log.sb, cur)}/${money(log.bb, cur)}${curCode}) - ${dateText(log.t)}`);
  lines.push(`Table '${String(venue || "Live").replace(/'/g, "")}' ${n}-max Seat #${btnSeat} is the button`);
  const bySeat = st.players.slice().sort((a, b) => seatNo(a.p) - seatNo(b.p));
  for (const pl of bySeat) {
    const start = pl.p === log.hero ? log.stacks.hero : log.stacks[`p${pl.p}`] ?? log.stacks.others;
    lines.push(`Seat ${seatNo(pl.p)}: ${names[pl.p]} (${money(start, cur)} in chips)`);
  }
  for (const x of st.lines[0].posts) {
    const what = x.kind === "sb" ? "small blind" : x.kind === "bb" ? "big blind" : "straddle";
    lines.push(`${names[x.p]}: posts ${what} ${money(x.amount, cur)}`);
  }
  lines.push("*** HOLE CARDS ***");
  if (log.cards) lines.push(`Dealt to Hero [${log.cards.slice(0, 2)} ${log.cards.slice(2, 4)}]`);
  let street = 0;
  const boardAt = (s) => log.board.slice(0, s + 2);
  const marker = (s) => {
    if (s === 1) lines.push(`*** FLOP *** [${cardsText(boardAt(1))}]`);
    if (s === 2) lines.push(`*** TURN *** [${cardsText(boardAt(1))}] [${log.board[3]}]`);
    if (s === 3) lines.push(`*** RIVER *** [${cardsText(boardAt(2))}] [${log.board[4]}]`);
  };
  for (const l of st.lines.slice(1)) {
    while (l.street > street) {
      street++;
      if (log.board.length >= street + 2) marker(street);
    }
    const who = names[l.p];
    const allin = l.allin ? " and is all-in" : "";
    if (l.kind === "fold") lines.push(`${who}: folds`);
    else if (l.kind === "check") lines.push(`${who}: checks`);
    else if (l.kind === "call") lines.push(`${who}: calls ${money(l.amount, cur)}${allin}`);
    else if (l.kind === "bet") lines.push(`${who}: bets ${money(l.amount, cur)}${allin}`);
    else if (l.kind === "raise") lines.push(`${who}: raises ${money(l.by, cur)} to ${money(l.to, cur)}${allin}`);
  }
  // The rest of the board, when the betting ended early with players all-in.
  if (st.showdown) {
    for (let s = street + 1; s <= 3; s++) if (log.board.length >= s + 2) marker(s);
  }
  if (res.uncalled) lines.push(`Uncalled bet (${money(res.uncalled.amount, cur)}) returned to ${names[res.uncalled.p]}`);
  if (st.showdown) {
    lines.push("*** SHOW DOWN ***");
    const left = st.players.filter((pl) => !pl.folded);
    for (const pl of left) {
      const c = pl.p === log.hero ? log.cards : log.shown[pl.p];
      if (c) lines.push(`${names[pl.p]}: shows [${c.slice(0, 2)} ${c.slice(2, 4)}]`);
    }
  }
  for (const [p, x] of Object.entries(res.collected)) if (x > 0) lines.push(`${names[+p]} collected ${money(x, cur)} from pot`);
  lines.push("*** SUMMARY ***");
  lines.push(`Total pot ${money(res.pot, cur)} | Rake ${money(res.rake, cur)}`);
  if (log.board.length) lines.push(`Board [${cardsText(log.board)}]`);
  const note = String(log.note || "").replace(/\s+/g, " ").trim();
  if (note) lines.push(`Note: ${note.slice(0, 500)}`);
  if (log.tags?.length) lines.push(`Tags: ${log.tags.join(", ")}`);
  if (session) lines.push(`Session: ${session}`);
  return lines.join("\n");
}

/**
 * The hand's line in a few words, as you'd tell it: "BTN raises to $6, you 3-bet to $20, BTN
 * calls. Flop Ks 7d 2c: BTN checks, you bet $15, BTN folds."
 */
export function lineSummary(log, st = replay(log)) {
  const cur = log.cur || "$";
  const m = (x) => money(x, cur);
  const streets = [[]];
  let raises = 0;
  for (const l of st.lines.slice(1)) {
    while (l.street >= streets.length) {
      streets.push([]);
      raises = 0;
    }
    if (l.kind === "fold" && !(l.street > 0 || l.p === log.hero)) continue;
    const you = l.p === log.hero;
    const who = you ? "you" : nameOf(log, l.p);
    const verb = (word) => (you ? word : `${word}s`);
    const allin = l.allin ? " all-in" : "";
    let text;
    if (l.kind === "fold") text = `${who} ${verb("fold")}`;
    else if (l.kind === "check") text = `${who} ${verb("check")}`;
    else if (l.kind === "call") text = `${who} ${verb("call")}${allin}`;
    else if (l.kind === "bet") text = `${who} ${verb("bet")} ${m(l.amount)}${allin}`;
    else {
      raises++;
      const word = l.street === 0 && raises > 1 ? `${raises + 1}-bet` : "raise";
      text = `${who} ${verb(word)} to ${m(l.to)}${allin}`;
    }
    streets[l.street].push(text);
  }
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  const NAMES = ["", "Flop", "Turn", "River"];
  return streets.map((acts, i) => {
    const said = acts.join(", ");
    if (i === 0) return said ? `${cap(said)}.` : "";
    const cards = log.board.slice(0, i + 2).slice(i === 1 ? 0 : -1).join(" ");
    return `${NAMES[i]} ${cards}${said ? `: ${said}` : ""}.`;
  }).filter(Boolean).join(" ");
}

// ---- Picking cards -----------------------------------------------------------------------------

/** The 52 cards in picker order: ranks from the ace down, in each suit. */
export const PICKER = [..."shdc"].flatMap((s) => [..."AKQJT98765432"].map((r) => r + s));

/** Two picked cards as a combo in the solver's order ("AhKd"). */
export const comboOf = (a, b) => holeString([a, b]);

/** A hand class like "AKs" for a combo. */
export function classOfCombo(combo) {
  const [r1, s1, r2_, s2] = combo;
  const i = RANKS.indexOf(r1);
  const j = RANKS.indexOf(r2_);
  const [hi, lo] = i >= j ? [r1, r2_] : [r2_, r1];
  if (r1 === r2_) return hi + lo;
  return hi + lo + (s1 === s2 ? "s" : "o");
}

/** Card id helper kept for tests: suits clubs first, like pt-server. */
export const cardIdOf = (c) => 4 * RANKS.indexOf(c[0]) + SUITS.indexOf(c[1]);

// ---- Looking up a spot -------------------------------------------------------------------------

/**
 * The preflop chart closest to a stack depth among charts without straddles or antes (with a
 * straddle, the straddle chart), preferring the session's rake: {chart, note}.
 */
export function pickChart(charts, { depthBb = 100, raked = false, straddle = false } = {}) {
  const plain = charts.filter((c) => {
    const cfg = c.pack.config;
    const hasStraddle = cfg.straddle_bb > 0;
    const hasAnte = (cfg.ante_bb || 0) + (cfg.bb_ante_bb || 0) > 0;
    return !hasAnte && hasStraddle === !!straddle;
  });
  const list = plain.length ? plain : charts;
  if (!list.length) return null;
  let best = null;
  for (const c of list) {
    const cfg = c.pack.config;
    const score = Math.abs(Math.log(depthBb / cfg.stack_bb)) + ((cfg.rake?.rate > 0) === raked ? 0 : 0.35);
    if (!best || score < best.score) best = { score, chart: c };
  }
  return best.chart;
}

/** The library spot for a pot: `raiser` and `caller` are chart seats, `pot` srp, 3bp or 4bp. */
export function findLibrarySpot(index, { raiser, caller, pot = "srp", depthBb = 100 }) {
  const SEATS6 = ["UTG", "HJ", "CO", "BTN", "SB", "BB"];
  const family = `${SEATS6[raiser].toLowerCase()}_vs_${SEATS6[caller].toLowerCase()}_${pot}`;
  const depthOf = (s) => s.depth_bb ?? (+(/_(\d+)bb$/.exec(s.id)?.[1] || 100));
  const familyOf = (s) => s.family ?? s.id.replace(/_\d+bb$/, "");
  const spots = (index?.spots || []).filter((s) => familyOf(s) === family && s.flops?.length && !(s.rake?.rate > 0) && !/_(straddle|ante)/.test(s.id));
  if (!spots.length) return null;
  const dist = (s) => Math.abs(Math.log(depthOf(s) / depthBb));
  const spot = spots.reduce((a, b) => (dist(b) < dist(a) - 1e-9 ? b : a));
  return { spot, depth: depthOf(spot) };
}
