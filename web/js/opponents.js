// Opponent profiles from your imported hand histories: the usual stats on every player you've
// played with (VPIP, PFR, 3-bet, c-bets, folds to c-bets, aggression, showdowns, ...), which
// player type of profiles.js each regular plays like, and what to do against them.
// Pure logic, no DOM: opponentsview.js draws it.

import { positions } from "./hands.js";
import { PROFILES, profileById } from "./profiles.js";

const LATE = new Set(["CO", "BTN", "SB"]);

/** A player's identity across hands: names are per site. */
export const playerKey = (site, name) => `${site}|${name}`;

/** Empty counters: each stat is [times, chances]. */
function blank(key, site, name) {
  const pair = () => [0, 0];
  return {
    key, site, name, hands: 0, first: Infinity, last: 0, net: 0, rake: 0,
    vpip: pair(), pfr: pair(), threebet: pair(), fold3bet: pair(), steal: pair(), foldBBsteal: pair(), limp: pair(), coldcall: pair(),
    cbet: pair(), foldCbet: pair(), raiseCbet: pair(), turnCbet: pair(), foldTurnCbet: pair(), xr: pair(), riverBet: pair(), foldRiver: pair(),
    sawFlop: pair(), wtsd: pair(), wsd: pair(), riverBetWon: pair(),
    post: { agg: 0, call: 0, fold: 0, check: 0 },
    opens: {}, // position -> [opens, chances]
    withHero: { hands: 0, flops: 0, heroNet: 0, keys: [] },
    shown: [], // [{key, cards, board, t}]
  };
}

const add = (pair, hit, chance = true) => {
  if (!chance) return;
  pair[1]++;
  if (hit) pair[0]++;
};

/**
 * What every player dealt into one hand did: Map name -> facts (the same fields as blank(),
 * as booleans or [hit, chance] for this hand). Exported for tests.
 */
export function handFacts(hand) {
  const pos = positions(hand).byName;
  const active = hand.players.filter((p) => p.active).map((p) => p.name);
  const facts = new Map();
  for (const name of active) facts.set(name, { pos: pos[name]?.pos || "?", acts: [], vpip: false, pfr: false, stats: {} });
  const stat = (name, id, hit) => {
    const f = facts.get(name);
    if (!f || f.stats[id]) return; // one chance per hand
    f.stats[id] = [hit ? 1 : 0, 1];
  };

  // ---- Preflop ----
  let raises = 0;
  let limpers = 0;
  let callers = 0;
  let opener = null;
  let lastAgg = null;
  const acted = new Set();
  const folded = new Set();
  for (const a of hand.actions) {
    if (a.street !== 0) continue;
    const f = facts.get(a.name);
    if (!f) continue;
    const first = !acted.has(a.name);
    const raise = a.kind === "raise" || a.kind === "bet";
    if (raises === 0 && limpers === 0 && first && LATE.has(f.pos)) {
      stat(a.name, "steal", raise);
    }
    if (raises === 0 && limpers === 0 && first && f.pos !== "BB") {
      f.open = [raise ? 1 : 0, 1];
    }
    if (raises === 0 && first && f.pos !== "BB") stat(a.name, "limp", a.kind === "call");
    if (raises === 1 && a.name !== opener) {
      stat(a.name, "threebet", raise);
      if (first && callers === 0) stat(a.name, "coldcall", a.kind === "call");
      if (f.pos === "BB" && first && callers === 0 && limpers === 0 && LATE.has(facts.get(opener)?.pos)) stat(a.name, "foldBBsteal", a.kind === "fold");
    }
    if (raises === 2 && a.name === opener) stat(a.name, "fold3bet", a.kind === "fold");
    if (a.kind === "call" || raise) f.vpip = true;
    if (raise) {
      f.pfr = true;
      raises++;
      lastAgg = a.name;
      if (raises === 1) opener = a.name;
      callers = 0;
    } else if (a.kind === "call") {
      if (raises === 0) limpers++;
      else callers++;
    }
    if (a.kind === "fold") folded.add(a.name);
    acted.add(a.name);
  }
  for (const [name, f] of facts) {
    // A walk in the big blind isn't a chance to play a hand.
    const walk = f.pos === "BB" && raises === 0 && limpers === 0 && !acted.has(name);
    f.stats.vpip = walk ? null : [f.vpip ? 1 : 0, 1];
    f.stats.pfr = walk ? null : [f.pfr ? 1 : 0, 1];
  }

  // ---- After the flop ----
  const inFlop = active.filter((n) => !folded.has(n));
  const sawFlop = hand.board.length >= 3 && inFlop.length >= 2;
  const out = new Set(folded);
  if (sawFlop) {
    for (const n of inFlop) stat(n, "sawFlop", true);
    const cbetFlop = new Set();
    for (let street = 1; street <= 3; street++) {
      let bets = 0;
      let bettor = null;
      const checked = new Set();
      const faced = new Set();
      for (const a of hand.actions) {
        if (a.street !== street) continue;
        const f = facts.get(a.name);
        if (!f) continue;
        const raise = a.kind === "bet" || a.kind === "raise";
        const p = f.post || (f.post = { agg: 0, call: 0, fold: 0, check: 0 });
        if (raise) p.agg++;
        else p[a.kind] = (p[a.kind] || 0) + 1;
        if (bets === 0) {
          if (street === 1 && a.name === lastAgg) {
            stat(a.name, "cbet", raise);
            if (raise) cbetFlop.add(a.name);
          }
          if (street === 2 && a.name === lastAgg && cbetFlop.has(a.name)) stat(a.name, "turnCbet", raise);
          if (street === 3) stat(a.name, "riverBet", raise);
        } else if (!faced.has(a.name)) {
          faced.add(a.name);
          if (street === 1 && bets === 1 && bettor === lastAgg && a.name !== lastAgg) {
            stat(a.name, "foldCbet", a.kind === "fold");
            stat(a.name, "raiseCbet", a.kind === "raise");
          }
          if (street === 2 && bets === 1 && bettor === lastAgg && cbetFlop.has(lastAgg) && a.name !== lastAgg) stat(a.name, "foldTurnCbet", a.kind === "fold");
          if (street === 3) stat(a.name, "foldRiver", a.kind === "fold");
          if (street === 1 && checked.has(a.name)) stat(a.name, "xr", a.kind === "raise");
        }
        if (a.kind === "check") checked.add(a.name);
        if (a.kind === "fold") out.add(a.name);
        if (raise) {
          bets++;
          bettor = a.name;
          if (street === 3) f.riverAgg = true;
        }
      }
    }
    const left = inFlop.filter((n) => !out.has(n));
    const showdown = left.length >= 2;
    for (const n of inFlop) {
      const sd = showdown && left.includes(n);
      stat(n, "wtsd", sd);
      if (sd) {
        const won = (hand.won[n] || 0) > 0;
        stat(n, "wsd", won);
        if (facts.get(n).riverAgg) stat(n, "riverBetWon", won);
      }
    }
  }
  for (const [name, f] of facts) {
    f.net = (hand.won[name] || 0) - (hand.invested[name] || 0);
    f.sawFlop = sawFlop && inFlop.includes(name);
  }
  return facts;
}

/**
 * Stats for every player in your hands, except you: [{key, site, name, hands, first, last, net
 * (bb), per100, stats..., type, exploits}], most hands first. `rows` are handdata.js rows (or
 * {hand}). Players with fewer than `min` hands are left out.
 */
export function opponentStats(rows, { min = 1 } = {}) {
  const players = new Map();
  for (const row of rows) {
    const hand = row.hand || row;
    let facts;
    try {
      facts = handFacts(hand);
    } catch {
      continue;
    }
    const hero = facts.get(hand.hero);
    const anon = new Set(hand.anon || []); // live players you didn't name aren't one person
    for (const [name, f] of facts) {
      if (name === hand.hero || anon.has(name)) continue;
      const key = playerKey(hand.site, name);
      const p = players.get(key) || blank(key, hand.site, name);
      players.set(key, p);
      p.hands++;
      p.first = Math.min(p.first, hand.t || Infinity);
      p.last = Math.max(p.last, hand.t || 0);
      p.net += f.net;
      for (const [id, v] of Object.entries(f.stats)) {
        if (!v) continue;
        p[id][0] += v[0];
        p[id][1] += v[1];
      }
      if (f.open && f.pos !== "?") {
        const o = p.opens[f.pos] || (p.opens[f.pos] = [0, 0]);
        o[0] += f.open[0];
        o[1] += f.open[1];
      }
      if (f.post) for (const k of Object.keys(p.post)) p.post[k] += f.post[k] || 0;
      if (hand.shown[name]) p.shown.push({ key: hand.key, cards: hand.shown[name], board: hand.board.join(""), t: hand.t, pos: f.pos });
      // Hands you played against them: both put money in on purpose, or both saw the flop.
      if (hero && ((f.vpip && hero.vpip) || (f.sawFlop && hero.sawFlop))) {
        p.withHero.hands++;
        if (f.sawFlop && hero.sawFlop) p.withHero.flops++;
        p.withHero.heroNet += hand.net;
        p.withHero.keys.push(hand.key);
      }
    }
  }
  const out = [];
  for (const p of players.values()) {
    if (p.hands < min) continue;
    p.per100 = p.hands ? (p.net / p.hands) * 100 : 0;
    const { agg, call, fold, check } = p.post;
    p.af = call ? agg / call : agg ? Infinity : null;
    p.afq = agg + call + fold + check ? agg / (agg + call + fold + check) : null;
    p.type = classify(p);
    p.exploits = exploits(p);
    p.shown.sort((a, b) => b.t - a.t);
    out.push(p);
  }
  return out.sort((a, b) => b.hands - a.hands || a.name.localeCompare(b.name));
}

/** A stat as a share, or null with too few chances. */
export function rate(pair, min = 1) {
  return pair && pair[1] >= min ? pair[0] / pair[1] : null;
}

// ---- Typical numbers and what to do when a player is outside them ----------------------------

/**
 * The stats with the range a solid winning regular in 6-max no-limit usually shows, and what to
 * do against a player above or below it. `min` is how many chances a read needs.
 */
export const STATS = [
  { id: "vpip", name: "VPIP", long: "Plays a hand (calls or raises preflop)", band: [0.2, 0.28], min: 25, street: "pre",
    high: "Plays far too many hands: raise their limps and calls with a wider value range, and value bet thinner after the flop.",
    low: "Plays very few hands: give their raises credit, and open wider when they're in the blinds." },
  { id: "pfr", name: "PFR", long: "Raises preflop", band: [0.16, 0.23], min: 25, street: "pre",
    high: "Raises a lot preflop: their ranges are wide, so defend and 3-bet more against them.",
    low: "Rarely raises preflop: when they do it's strong, so fold more of your marginal hands to it." },
  { id: "threebet", name: "3-bet", long: "3-bets against a raise", band: [0.06, 0.11], min: 20, street: "pre",
    high: "3-bets a lot: 4-bet your strong hands for value and call more of their 3-bets in position.",
    low: "Rarely 3-bets: their 3-bets are strong, so fold your weaker opens to them." },
  { id: "fold3bet", name: "Fold to 3-bet", long: "Folds an open to a 3-bet", band: [0.4, 0.58], min: 10, street: "pre",
    high: "Folds too often to 3-bets: 3-bet their opens light, especially from the blinds and the button.",
    low: "Rarely folds to 3-bets: 3-bet them for value, bigger, and bluff 3-bet less." },
  { id: "steal", name: "Steal", long: "Opens from the CO, BTN or SB when folded to", band: [0.35, 0.52], min: 15, street: "pre",
    high: "Steals a lot from late position: 3-bet and defend wider against their late opens.",
    low: "Rarely steals: their late-position opens are strong." },
  { id: "foldBBsteal", name: "BB folds to steal", long: "Folds the big blind to a late open", band: [0.28, 0.45], min: 10, street: "pre",
    high: "Folds the big blind too often: open wider when they're in the big blind.",
    low: "Defends the big blind a lot: open a little tighter and value bet more after the flop." },
  { id: "limp", name: "Limp", long: "Limps in when no one has raised", band: [0, 0.05], min: 20, street: "pre",
    high: "Limps: raise their limps with a wide value range, bigger for each limper.",
    low: null },
  { id: "cbet", name: "Flop c-bet", long: "Bets the flop after raising preflop", band: [0.5, 0.72], min: 10, street: "post",
    high: "C-bets almost every flop: call their c-bets wider in position and check-raise more out of position.",
    low: "Rarely c-bets: their c-bets are strong; when they check, bet." },
  { id: "foldCbet", name: "Fold to c-bet", long: "Folds to a flop c-bet", band: [0.35, 0.55], min: 10, street: "post",
    high: "Folds to flop c-bets too often: c-bet most of your range, small.",
    low: "Rarely folds to flop c-bets: c-bet less as a bluff and bet bigger with value." },
  { id: "turnCbet", name: "Turn barrel", long: "Bets the turn again after c-betting the flop", band: [0.45, 0.65], min: 8, street: "post",
    high: "Keeps betting the turn: call their flop c-bets with hands that can take a second bet.",
    low: "Gives up on the turn after a c-bet: float their flop c-bets in position and bet when they check the turn." },
  { id: "foldTurnCbet", name: "Fold to turn barrel", long: "Folds to a second bet on the turn", band: [0.35, 0.55], min: 8, street: "post",
    high: "Gives up on the turn: bet the turn again with your bluffs after they call the flop.",
    low: "Rarely folds to a turn bet: bet the turn for value, not as a bluff." },
  { id: "xr", name: "Flop check-raise", long: "Check-raises the flop after checking", band: [0.06, 0.14], min: 10, street: "post",
    high: "Check-raises the flop a lot: check back more of your medium hands, and call their raises wider.",
    low: "Rarely check-raises: bet your thin value and draws freely when they check." },
  { id: "riverBet", name: "River bet", long: "Bets the river when checked to or first to act", band: [0.25, 0.45], min: 10, street: "post",
    high: "Bets the river a lot: call their river bets wider with bluff catchers.",
    low: "Rarely bets the river: their river bets are strong." },
  { id: "foldRiver", name: "Fold to river bet", long: "Folds to a river bet", band: [0.35, 0.55], min: 8, street: "post",
    high: "Folds to river bets too often: bluff the river more.",
    low: "Rarely folds the river: don't bluff them on the river, and value bet thinner." },
  { id: "wtsd", name: "WTSD", long: "Goes to showdown after seeing the flop", band: [0.24, 0.32], min: 15, street: "post",
    high: "Goes to showdown a lot: value bet thinner and bluff less on the turn and river.",
    low: "Folds before showdown a lot: keep betting your bluffs on later streets." },
  { id: "wsd", name: "W$SD", long: "Wins at showdown", band: [0.47, 0.56], min: 10, street: "post",
    high: "Wins most showdowns: they get there with strong hands, so believe their big bets.",
    low: "Loses at showdown: they call too wide, so value bet more and bigger." },
];
export const STAT = Object.fromEntries(STATS.map((s) => [s.id, s]));

/** The aggression factor's band, after the flop: (bets + raises) / calls. */
export const AF_BAND = [1.8, 3.5];

/**
 * What to do against a player: [{id, side: "high" | "low", text, value, chances, band, early}],
 * the biggest misses first. `early` means the read rests on few chances.
 */
export function exploits(p) {
  const out = [];
  for (const s of STATS) {
    const v = rate(p[s.id], Math.ceil(s.min / 2));
    if (v === null) continue;
    const side = v > s.band[1] ? "high" : v < s.band[0] ? "low" : null;
    if (!side || !s[side]) continue;
    const width = s.band[1] - s.band[0] || 0.1;
    const miss = (side === "high" ? v - s.band[1] : s.band[0] - v) / width;
    out.push({ id: s.id, side, text: s[side], value: v, chances: p[s.id][1], band: s.band, early: p[s.id][1] < s.min, miss });
  }
  if (p.af !== null && p.post.agg + p.post.call >= 20) {
    const side = p.af > AF_BAND[1] ? "high" : p.af < AF_BAND[0] ? "low" : null;
    if (side) {
      out.push({
        id: "af", side, value: p.af, chances: p.post.agg + p.post.call, band: AF_BAND, early: p.post.agg + p.post.call < 40,
        miss: side === "high" ? (Math.min(p.af, 10) - AF_BAND[1]) / 1.7 : (AF_BAND[0] - p.af) / 1.7,
        text: side === "high" ? "Very aggressive after the flop: call down lighter and let them bluff into you."
          : "Passive after the flop: their bets and raises are strong, so fold your marginal hands to them and bet your value yourself.",
      });
    }
  }
  // Calls much more than raises preflop: wide, capped calling ranges.
  const vpip = rate(p.vpip, 20);
  const pfr = rate(p.pfr, 20);
  if (vpip !== null && pfr !== null && vpip - pfr > 0.14) {
    out.push({ id: "gap", side: "high", value: vpip - pfr, chances: p.vpip[1], band: [0, 0.1], early: p.vpip[1] < 40, miss: (vpip - pfr - 0.1) / 0.1,
      text: `Calls much more than raises preflop (VPIP ${Math.round(vpip * 100)}, PFR ${Math.round(pfr * 100)}): their calling ranges are wide and capped, so bet bigger for value against them.` });
  }
  return out.sort((a, b) => (a.early - b.early) || (b.miss - a.miss));
}

// ---- Player types ------------------------------------------------------------------------------

/** How each player type of profiles.js shows up in the stats: [stat, test, min chances]. */
const SIGNS = {
  station: [["vpip", (v) => v >= 0.33, 25], ["foldCbet", (v) => v <= 0.33, 10], ["wtsd", (v) => v >= 0.33, 15], ["af", (v) => v < 1.5, 20], ["foldRiver", (v) => v <= 0.3, 8]],
  nit: [["vpip", (v) => v <= 0.16, 25], ["pfr", (v) => v <= 0.12, 25], ["foldCbet", (v) => v >= 0.6, 10], ["fold3bet", (v) => v >= 0.62, 10], ["foldRiver", (v) => v >= 0.6, 8]],
  maniac: [["af", (v) => v >= 4.5, 20], ["pfr", (v) => v >= 0.3, 25], ["threebet", (v) => v >= 0.14, 20], ["foldCbet", (v) => v <= 0.3, 10], ["cbet", (v) => v >= 0.8, 10]],
  turnfolder: [["foldCbet", (v) => v <= 0.45, 10], ["foldTurnCbet", (v) => v >= 0.6, 8]],
  riverhonest: [["riverBetWon", (v) => v >= 0.8, 5], ["riverBet", (v) => v <= 0.25, 10]],
};

/** The preflop style in the usual words. */
function style(vpip, pfr) {
  if (vpip === null) return null;
  if (vpip >= 0.4 && pfr < vpip * 0.4) return "Loose and passive";
  if (vpip >= 0.33 && pfr >= 0.25) return "Very loose and aggressive";
  if (vpip >= 0.28) return pfr >= 0.2 ? "Loose and aggressive" : "Loose and passive";
  if (vpip <= 0.16) return "Very tight";
  return pfr >= vpip * 0.7 ? "Tight and aggressive" : "Tight and passive";
}

/**
 * Which player type a player plays like: {style, id, name, score, signs: [{stat, value, hit}],
 * early} or {style, id: null} when no type fits (or there are too few hands).
 */
export function classify(p) {
  const vpip = rate(p.vpip, 20);
  const pfr = rate(p.pfr, 20);
  const out = { style: style(vpip, pfr), id: null, name: null, score: 0, signs: [], early: p.hands < 100 };
  const value = (id) => (id === "af" ? (p.post.agg + p.post.call >= 20 ? p.af : null) : null);
  let best = null;
  for (const profile of PROFILES) {
    const signs = (SIGNS[profile.id] || []).map(([id, test, min]) => {
      const v = id === "af" ? value(id) : rate(p[id], min);
      return { stat: id, value: v, hit: v !== null && test(v) };
    }).filter((s) => s.value !== null);
    const hits = signs.filter((s) => s.hit).length;
    const need = Math.min(2, (SIGNS[profile.id] || []).length);
    if (hits < need) continue;
    const score = hits / signs.length;
    if (score < 0.6) continue;
    if (!best || score > best.score || (score === best.score && hits > best.hits)) best = { profile, score, signs, hits };
  }
  if (best) Object.assign(out, { id: best.profile.id, name: best.profile.name, score: best.score, signs: best.signs });
  return out;
}

export { profileById };

// ---- Notes -------------------------------------------------------------------------------------

export const NOTES = "pokertrainer.opponents.v1";

/** Your notes on players: {key: {note, type}} where `type` overrides the detected player type. */
export function loadNotes(storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage?.getItem(NOTES) || "{}");
    const out = {};
    for (const [k, v] of Object.entries(raw || {})) {
      if (!v || typeof v !== "object") continue;
      const note = typeof v.note === "string" ? v.note.slice(0, 2000) : "";
      const type = v.type === "none" || profileById(v.type) ? v.type : null;
      if (note || type) out[k] = { note, type };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveNotes(notes, storage = globalThis.localStorage) {
  try {
    storage.setItem(NOTES, JSON.stringify(notes));
    return true;
  } catch {
    return false;
  }
}
