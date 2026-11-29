// Rake: what each stake you've played takes, measured from your hand histories, and the rake
// presets the solver tabs offer.
//
// Each hand history has the pot and what the site took from it (rake plus jackpot and similar
// fees). Per stake (site, currency and blinds) that gives:
//   rate   the share of the pot taken while under the cap: a high quantile of rake / pot over
//          the raked hands not at the cap, since sites round the rake down to the cent
//   cap    the most taken from a pot, when at least two pots that would have paid more at the
//          rate were taken exactly that (otherwise no cap was reached in your hands)
//   nfnd   "no flop, no drop": hands that ended before the flop weren't raked (null until one did)
//   paid   the rake you paid, shared by what each player put in the pot ("weighted
//          contributed"), in bb and per 100 hands
// A stake is raked if any of its hands was, so hands that end before the flop at a raked table
// are graded with a raked chart.

import { stakesText } from "./hhparse.js";

const RATE_QUANTILE = 0.9;
const MIN_RAKED = 20; // fewer raked hands than this and the numbers are rough

/** Which stake a hand was played at: site, currency and blinds. */
export function stakeKey(hand) {
  return `${hand.site}|${hand.cur}|${hand.sb}|${hand.bb}`;
}

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i];
}

/**
 * The rake at every stake in `hands`, the most played first:
 * {key, site, stakes, n, raked, flops, unraked, rate, cap_bb, capHands, nfnd, rough, paid_bb, per100, rake: {rate, cap_bb}}
 * (raked and flops count hands). `rough` is true with fewer than 20 raked hands, and `unraked`
 * only after 20 hands that saw a flop without rake: small pots can round down to no rake.
 * `rake` is what to solve with: no rake if no hand was raked, cap 0 when no cap was seen.
 */
export function measureRake(hands) {
  const groups = new Map();
  for (const h of hands) {
    const key = stakeKey(h);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }
  return [...groups].map(([key, list]) => stakeRake(key, list)).sort((a, b) => b.n - a.n);
}

function stakeRake(key, list) {
  const first = list[0];
  const cent = 0.01 / first.bb; // a cent (or the smallest coin) in bb
  const raked = list.filter((h) => h.rake > 0 && h.pot > 0);
  const most = raked.reduce((m, h) => Math.max(m, h.rake), 0);
  const atMost = raked.filter((h) => h.rake >= most - cent / 2);
  const under = raked.filter((h) => h.rake < most - cent / 2);
  // Big pots say the most about the rate: the cent the rake is rounded by matters less.
  const big = under.filter((h) => h.pot >= 200 * cent);
  const ratios = (big.length >= 5 ? big : under.length ? under : raked).map((h) => h.rake / h.pot).sort((a, b) => a - b);
  let rate = quantile(ratios, RATE_QUANTILE);
  rate = Math.round(rate * 1000) / 1000;
  // A cap shows as the same largest rake on pots that would have paid more at the rate.
  const over = atMost.filter((h) => h.pot * rate > h.rake + cent).length;
  const capped = over >= 2;
  const cap = capped ? Math.round(most * 100) / 100 : 0;
  const preflop = list.filter((h) => h.board.length === 0 && h.pot > 0);
  const flops = list.filter((h) => h.board.length >= 3).length;
  // Unknown (null) until a hand ends before the flop.
  const nfnd = raked.length && preflop.length ? preflop.every((h) => !(h.rake > 0)) : null;
  let paid = 0;
  for (const h of raked) paid += h.rake * Math.max(0, Math.min(1, (h.invested?.[h.hero] || 0) / h.pot));
  return {
    key, site: first.site, stakes: stakesText(first), cur: first.cur, bb: first.bb,
    n: list.length, raked: raked.length, flops, unraked: !raked.length && flops >= MIN_RAKED, rate: raked.length ? rate : 0, cap_bb: cap, capHands: capped ? over : 0,
    largest_bb: most, nfnd, rough: raked.length < MIN_RAKED, paid_bb: paid, per100: list.length ? (paid / list.length) * 100 : 0,
    rake: raked.length ? { rate, cap_bb: cap } : { rate: 0, cap_bb: 0 },
  };
}

/** "5% capped at 3bb", "4.5%, no cap", "no rake". */
export function rakeText(rake) {
  if (!(rake?.rate > 0)) return "no rake";
  const rate = `${+(rake.rate * 100).toFixed(2)}%`;
  return rake.cap_bb > 0 ? `${rate} capped at ${+rake.cap_bb.toFixed(2)}bb` : `${rate}, no cap`;
}

/**
 * The rake presets for the solver tabs: no rake, the bundled charts' rake, and every stake
 * measured from your hands. [{id, name, rake: {rate, cap_bb}}]
 */
export function rakePresets(stakes = []) {
  const out = [
    { id: "none", name: "No rake", rake: { rate: 0, cap_bb: 0 } },
    { id: "charts", name: "5% capped at 3bb (the bundled charts)", rake: { rate: 0.05, cap_bb: 3 } },
  ];
  for (const s of stakes) {
    if (!s.raked) continue;
    const text = s.rake.cap_bb > 0 ? rakeText(s.rake) : `${rakeText(s.rake).replace(", no cap", "")}, no cap seen`;
    out.push({ id: `hands:${s.key}`, name: `${s.site} ${s.stakes}: ${text}${s.rough ? " (few hands)" : ""}`, rake: s.rake });
  }
  return out;
}

/** The preset matching a rake, or "custom". */
export function presetFor(presets, rake) {
  const same = (a, b) => Math.abs((a.rate || 0) - (b.rate || 0)) < 1e-6 && Math.abs((a.cap_bb || 0) - (b.cap_bb || 0)) < 1e-6;
  return presets.find((p) => same(p.rake, rake || {}))?.id || "custom";
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/**
 * A rake preset picker for a form with a rate input (in %) and a cap input (in bb): picking a
 * preset fills them, typing in them picks the matching preset (or Custom). Your hands' stakes
 * are added once `loadStakes()` resolves. Returns {sync()}, to call after the inputs are filled
 * some other way.
 */
export function wireRakePreset(select, rateInput, capInput, loadStakes) {
  let presets = rakePresets();
  const current = () => ({ rate: (parseFloat(rateInput.value) || 0) / 100, cap_bb: parseFloat(capInput.value) || 0 });
  const sync = () => {
    select.value = presetFor(presets, current());
  };
  const render = () => {
    select.innerHTML = presets.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("") + `<option value="custom">Custom</option>`;
    sync();
  };
  select.onchange = () => {
    const p = presets.find((x) => x.id === select.value);
    if (!p) return;
    rateInput.value = String(+(p.rake.rate * 100).toFixed(3));
    capInput.value = String(p.rake.cap_bb);
  };
  rateInput.addEventListener("input", sync);
  capInput.addEventListener("input", sync);
  render();
  loadStakes?.().then((stakes) => {
    presets = rakePresets(stakes);
    render();
  }).catch(() => {});
  return { sync };
}
