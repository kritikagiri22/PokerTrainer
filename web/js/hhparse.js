// Reads hand histories as the poker sites write them: PokerStars (including Zoom) and GGPoker
// (PokerCraft exports). Other sites that copy the PokerStars format often work too, and so do the
// live hands you log in the Live tab (live.js writes them in the same format, with a "Live Hand"
// header and Note, Tags and Session lines after the summary).
//
// parseHands(text) -> {hands, skipped: [{id, reason}]}
//
// A hand, with every amount in big blinds:
//   {key, site, id, t (ms), table, max, button (seat number), sb, bb (in money), cur,
//    players: [{seat, name, stack, active}], hero, cards ("AhKd"),
//    posts: [{name, kind: "sb" | "bb" | "both" | "ante" | "straddle" | "other", amount}],
//    actions: [{street (0 preflop .. 3 river), name, kind: "fold" | "check" | "call" | "bet" | "raise",
//               amount (put in by this action), to (the player's total on the street), allin}],
//    board: ["Jd", "6s", ...], pot, rake, won: {name: bb}, returned: {name: bb}, shown: {name: "AhKd"},
//    invested: {name: bb}, net (the hero's result), raw (the original text)}
//   Live hands also have note, tags, session (the live session's id) and anon (the players you
//   didn't name, called by their position, who aren't the same person from hand to hand).
// Cash games of No-Limit Hold'em only: tournaments and other games are skipped with a reason.

const RANKS = "23456789TJQKA";
const SUITS = "cdhs";
const STREET = { FLOP: 1, TURN: 2, RIVER: 3 };

const money = (s) => parseFloat(String(s).replace(/[^\d.]/g, ""));
const round = (x) => Math.round(x * 1000) / 1000;

/** A card like "Ah", or null. */
export function normCard(s) {
  const m = /^([2-9TJQKA]|10)([cdhs])$/i.exec(String(s).trim());
  if (!m) return null;
  const r = m[1] === "10" ? "T" : m[1].toUpperCase();
  return r + m[2].toLowerCase();
}

/** Hole cards in the solver's order: the higher card first ("AhKd", "QsQd"). */
export function holeString(cards) {
  const id = (c) => 4 * RANKS.indexOf(c[0]) + SUITS.indexOf(c[1]);
  return [...cards].sort((a, b) => id(b) - id(a)).join("");
}

const HEADER = /^\s*(?:PokerStars(?: Zoom| Home Game)? Hand|Poker Hand|Live Hand|Hand) #/;
/** The position names live.js gives players you didn't name. */
const POSITION_NAME = /^(UTG(\+\d)?|LJ|HJ|CO|BTN|SB|BB)$/;

/** Splits a file into one text per hand. */
export function splitHands(text) {
  const lines = String(text).replace(/^﻿/, "").split(/\r?\n/);
  const out = [];
  let cur = null;
  for (const line of lines) {
    if (HEADER.test(line)) {
      if (cur) out.push(cur.join("\n"));
      cur = [line.trim()];
    } else if (cur) {
      cur.push(line.trimEnd());
    }
  }
  if (cur) out.push(cur.join("\n"));
  return out.map((h) => h.trim()).filter(Boolean);
}

export function parseHands(text) {
  const hands = [];
  const skipped = [];
  const seen = new Set();
  for (const chunk of splitHands(text)) {
    const r = parseHand(chunk);
    if (r.hand) {
      if (seen.has(r.hand.key)) continue;
      seen.add(r.hand.key);
      hands.push(r.hand);
    } else {
      skipped.push({ id: r.id || "", reason: r.reason });
    }
  }
  return { hands, skipped };
}

/** Parses one hand: {hand} or {id, reason} when it can't be used. */
export function parseHand(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l.length);
  const head = lines[0] || "";
  const idm = /#\s*([A-Za-z]*\d+)\s*:?/.exec(head);
  const id = idm ? idm[1] : "";
  const site = /^PokerStars/.test(head) ? "PokerStars" : /^Poker Hand #/.test(head) ? "GGPoker" : /^Live Hand #/.test(head) ? "Live" : "Other";
  const fail = (reason) => ({ id, reason });
  if (!id) return fail("No hand number in the first line.");
  if (/Tournament|Tourney|\bTM\d/.test(head)) return fail("Tournament hand (only cash games are read).");
  if (!/Hold'?em No Limit/i.test(head) || /Short Deck|6\+/i.test(head)) return fail("Not No-Limit Hold'em.");
  const stakes = /\(\s*([^\d\s(]*)\s*([\d.,]+)\s*\/\s*([^\d\s]*)\s*([\d.,]+)(?:\s+([A-Z]{3}))?\s*\)/.exec(head);
  if (!stakes) return fail("No stakes in the first line.");
  const sbMoney = money(stakes[2]);
  const bbMoney = money(stakes[4]);
  if (!(bbMoney > 0)) return fail("The big blind is zero.");
  const cur = stakes[1] || stakes[3] || (stakes[5] ? `${stakes[5]} ` : "");
  const bb = (s) => round(money(s) / bbMoney);
  const dm = /(\d{4})[/-](\d{1,2})[/-](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(head);
  const t = dm ? new Date(+dm[1], +dm[2] - 1, +dm[3], +dm[4], +dm[5], +(dm[6] || 0)).getTime() : 0;

  const hand = {
    key: `${site}|${id}`, site, id, t, table: "", max: 0, button: 0, sb: sbMoney, bb: bbMoney, cur,
    players: [], hero: null, cards: null, posts: [], actions: [], board: [], pot: 0, rake: 0,
    won: {}, returned: {}, shown: {}, invested: {}, net: 0, raw: text,
  };

  // Table and seats first, so names can be matched in every other line.
  const TABLE = /^Table '(.*)' (\d+)-max.*?Seat #(\d+) is the button/;
  const SEAT = /^Seat (\d+): (.+?) \([^\d(]*([\d.,]+) in chips[^)]*\)(.*)$/;
  for (const line of lines.slice(1)) {
    if (/^\*\*\*/.test(line)) break;
    const tm = TABLE.exec(line);
    if (tm) {
      hand.table = tm[1];
      hand.max = +tm[2];
      hand.button = +tm[3];
      continue;
    }
    const sm = SEAT.exec(line);
    if (sm) hand.players.push({ seat: +sm[1], name: sm[2], stack: bb(sm[3]), active: !/sitting out|out of hand/i.test(sm[4] || "") });
  }
  // Players are matched by name; the longest first, in case one name starts with another.
  const names = hand.players.map((p) => p.name).sort((a, b) => b.length - a.length);
  const byName = new Map(hand.players.map((p) => [p.name, p]));
  const commit = new Map(); // what each player has in on the current street
  const dead = new Map();
  let street = 0;
  let dealt = false; // past the hole cards: actions count from here
  let summary = false;
  let dealtLines = 0;

  function who(line) {
    for (const n of names) if (line.startsWith(`${n}: `)) return [n, line.slice(n.length + 2)];
    // GGPoker writes "Hero: " but some sites leave out the colon for posts.
    return [null, line];
  }

  function act(name, kind, amount, to, allin) {
    const p = byName.get(name);
    if (p) p.active = true;
    hand.actions.push({ street, name, kind, amount: round(amount), to: round(to), allin: !!allin });
  }

  function readLine(line) {
    if (summary) return;
    const [name, rest] = who(line);
    if (name) {
      const allin = /and is all-in/.test(rest);
      let m;
      if ((m = /^posts (?:the )?(small blind|big blind|small & big blinds|ante|straddle|dead)?\s*(?:blind\s*)?[^\d]*([\d.,]+)/i.exec(rest))) {
        const what = (m[1] || "").toLowerCase();
        const amount = bb(m[2]);
        const kind = what === "small blind" ? "sb" : what === "big blind" ? "bb" : what === "small & big blinds" ? "both" : what === "ante" ? "ante" : what === "straddle" ? "straddle" : "other";
        hand.posts.push({ name, kind, amount });
        const p = byName.get(name);
        if (p) p.active = true;
        if (kind === "ante" || kind === "other") dead.set(name, (dead.get(name) || 0) + amount);
        else if (kind === "both") {
          // The small blind part is dead money, the big blind part is live.
          const live = Math.min(amount, 1);
          dead.set(name, (dead.get(name) || 0) + round(amount - live));
          commit.set(name, Math.max(commit.get(name) || 0, live));
        } else commit.set(name, Math.max(commit.get(name) || 0, amount));
        return;
      }
      if (!dealt) return; // before the hole cards only posts count
      if (/^folds/.test(rest)) return act(name, "fold", 0, commit.get(name) || 0, false);
      if (/^checks/.test(rest)) return act(name, "check", 0, commit.get(name) || 0, false);
      if ((m = /^calls [^\d]*([\d.,]+)/.exec(rest))) {
        const add = bb(m[1]);
        const to = round((commit.get(name) || 0) + add);
        commit.set(name, to);
        return act(name, "call", add, to, allin);
      }
      if ((m = /^bets [^\d]*([\d.,]+)/.exec(rest))) {
        const add = bb(m[1]);
        const to = round((commit.get(name) || 0) + add);
        commit.set(name, to);
        return act(name, "bet", add, to, allin);
      }
      if ((m = /^raises [^\d]*([\d.,]+) to [^\d]*([\d.,]+)/.exec(rest))) {
        const to = bb(m[2]);
        const add = round(to - (commit.get(name) || 0));
        commit.set(name, to);
        return act(name, "raise", add, to, allin);
      }
      if ((m = /^shows \[([^\]]+)\]/.exec(rest))) {
        const cards = m[1].split(/\s+/).map(normCard).filter(Boolean);
        if (cards.length === 2) hand.shown[name] = holeString(cards);
        return;
      }
      return; // mucks, chat, time-outs
    }
    let m;
    if ((m = /^Dealt to (.+?) \[([^\]]+)\]/.exec(line))) {
      const n = names.find((x) => x === m[1]);
      const cards = m[2].split(/\s+/).map(normCard).filter(Boolean);
      if (n && cards.length === 2) {
        hand.hero = n;
        hand.cards = holeString(cards);
        byName.get(n).active = true;
      }
      return;
    }
    if ((m = /^Dealt to (.+?)\s*$/.exec(line))) {
      const p = byName.get(m[1]);
      if (p) {
        p.dealt = true;
        dealtLines++;
      }
      return;
    }
    if ((m = /^Uncalled bet \([^\d]*([\d.,]+)\) returned to (.+)$/.exec(line))) {
      const n = m[2].trim();
      hand.returned[n] = round((hand.returned[n] || 0) + bb(m[1]));
      return;
    }
    if ((m = /^(.+?) collected [^\d]*([\d.,]+) from/.exec(line))) {
      const n = names.find((x) => x === m[1]) || m[1];
      hand.won[n] = round((hand.won[n] || 0) + bb(m[2]));
    }
  }

  for (const line of lines.slice(1)) {
    const mark = /^\*\*\* ?(FIRST |SECOND |THIRD )?([A-Z ]+?) ?\*\*\*(.*)$/.exec(line);
    if (mark) {
      const run = (mark[1] || "").trim();
      const what = mark[2].trim();
      if (what === "HOLE CARDS") dealt = true;
      if (what === "SUMMARY") summary = true;
      if (STREET[what] !== undefined) {
        dealt = true;
        // Run it twice: the first board is the hand's board; there are no decisions after.
        if (run === "SECOND" || run === "THIRD") continue;
        const cards = [...mark[3].matchAll(/\[([^\]]+)\]/g)].flatMap((x) => x[1].split(/\s+/)).map(normCard).filter(Boolean);
        hand.board = cards.slice(0, STREET[what] + 2);
        street = STREET[what];
        for (const [n, v] of commit) hand.invested[n] = round((hand.invested[n] || 0) + v);
        commit.clear();
      }
      continue;
    }
    if (summary) {
      let m;
      if ((m = /^Total pot [^\d]*([\d.,]+)(.*)$/.exec(line))) {
        hand.pot = bb(m[1]);
        let fees = 0;
        for (const f of m[2].matchAll(/\|\s*(Rake|Jackpot|Bingo|Fortune|Tax|Fee)s?\s*[^\d|]*([\d.,]+)/gi)) fees += bb(f[2]);
        hand.rake = round(fees);
      } else if (!hand.board.length && (m = /^Board \[([^\]]+)\]/.exec(line))) {
        hand.board = m[1].split(/\s+/).map(normCard).filter(Boolean);
      } else if (site === "Live" && (m = /^Note: (.*)$/.exec(line))) {
        hand.note = m[1].slice(0, 500);
      } else if (site === "Live" && (m = /^Tags: (.*)$/.exec(line))) {
        hand.tags = m[1].split(",").map((x) => x.trim()).filter(Boolean).slice(0, 12);
      } else if (site === "Live" && (m = /^Session: (\S+)$/.exec(line))) {
        hand.session = m[1].slice(0, 40);
      }
      continue;
    }
    if (!dealt && (TABLE.test(line) || SEAT.test(line))) continue;
    readLine(line);
  }
  for (const [n, v] of commit) hand.invested[n] = round((hand.invested[n] || 0) + v);
  for (const [n, v] of dead) hand.invested[n] = round((hand.invested[n] || 0) + v);
  for (const [n, v] of Object.entries(hand.returned)) hand.invested[n] = round((hand.invested[n] || 0) - v);
  // GGPoker deals to every player in the hand by name: anyone else is sitting out.
  if (dealtLines) for (const p of hand.players) if (!p.dealt && p.name !== hand.hero && !hand.posts.some((x) => x.name === p.name) && !hand.actions.some((a) => a.name === p.name)) p.active = false;
  for (const p of hand.players) delete p.dealt;

  if (!hand.hero) return fail("No hole cards for you in this hand (were you sitting out?).");
  if (site === "Live") hand.anon = hand.players.map((p) => p.name).filter((n) => n !== hand.hero && POSITION_NAME.test(n));
  hand.net = round((hand.won[hand.hero] || 0) - (hand.invested[hand.hero] || 0));
  return { hand };
}

/** Big-blind amounts as money: 2.5 -> "$0.25" at $0.05/$0.10. */
export function moneyText(hand, bbAmount) {
  const v = bbAmount * hand.bb;
  const d = Math.abs(v) >= 100 || Number.isInteger(v) ? 0 : 2;
  return `${v < 0 ? "−" : ""}${hand.cur}${Math.abs(v).toFixed(d)}`;
}

/** The hand's stakes: "$0.05/$0.10". */
export function stakesText(hand) {
  const f = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(2));
  return `${hand.cur}${f(hand.sb)}/${hand.cur}${f(hand.bb)}`;
}
