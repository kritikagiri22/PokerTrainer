// Variance tab: how much a real win rate swings, the chance of going broke, the bankroll a stake
// needs and what it takes to move up. It starts from your numbers in the Bankroll tab (win rate,
// its spread, your bankroll and the stake you play most), and every number can be changed.

import * as V from "./variance.js";
import * as B from "./bankroll.js";
import * as D from "./handdata.js";

const state = {
  root: null,
  hooks: {},
  mine: null, // your numbers from the Bankroll tab (V.fromResults)
  settings: {},
  seed: 1,
  timer: null,
  sim: null,
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const signed = (x, d = 1) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(d)}`;
const pct = (p) => (p >= 0.995 && p < 1 ? ">99%" : p > 0 && p < 0.001 ? "<0.1%" : p < 0.01 && p > 0 ? `${(p * 100).toFixed(1)}%` : `${Math.round(p * 100)}%`);
const handsText = (n) => (!Number.isFinite(n) ? "never" : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M hands` : n >= 1000 ? `${Math.round(n / 1000).toLocaleString()}k hands` : `${Math.round(n)} hands`);
const bis = (bb) => signed(bb / 100, Math.abs(bb) >= 10000 ? 0 : 1);
const buyins = (bb) => `${(bb / 100).toFixed(bb >= 1000 ? 0 : 1)} buy-ins`;
const stakeText = (sb, bb, cur) => B.stakesLabel(sb, bb, cur);

/** hooks: {onOpenBankroll()} */
export async function initVariance(root, hooks = {}) {
  state.root = root;
  state.hooks = hooks;
  state.settings = V.loadSettings();
  root.innerHTML = `<div class="variance"><div id="vr-body"><p class="hint">Loading your results…</p></div></div>`;
  let resize;
  window.addEventListener("resize", () => {
    clearTimeout(resize);
    resize = setTimeout(() => root.isConnected && !root.hidden && drawChart(), 150);
  });
  D.onHandsChange(() => {
    if (root.isConnected && !root.hidden) refreshVariance();
  });
  await refreshVariance();
}

/** Reads your results again (they change in the Bankroll and Hands tabs) and redraws. */
export async function refreshVariance() {
  if (!state.root) return;
  const data = B.loadBankroll();
  let rows = [];
  try {
    rows = await D.loadRows();
  } catch {}
  const all = B.allSessions(data, B.handSessions(rows), rows);
  const stakes = B.byStake(all);
  const cur = data.settings.cur || stakes[0]?.cur || "$";
  const roll = data.settings.start || data.moves.length ? B.bankrollSeries(all, data.moves, { start: data.settings.start, cur }).at(-1).value : null;
  state.mine = V.fromResults({ rates: B.winRates(all), stakes: stakes.filter((s) => s.cur === cur), bankroll: roll, handsPerHour: V.handsPerHour(all) });
  state.mine.cur ||= cur;
  state.mine.sessions = all.length;
  render();
}

// ---- Inputs ---------------------------------------------------------------------------------------

/** The numbers in use: yours where you haven't set one. */
function inputs() {
  const s = state.settings;
  const m = state.mine || {};
  const source = s.source || (m.wr != null ? "results" : "custom");
  const wr = source === "results" && m.wr != null ? m.wr : source === "adjusted" && m.adj != null ? m.adj : s.wr ?? 5;
  const sd = s.sd ?? (m.sd != null ? Math.round(m.sd) : V.DEFAULT_SD);
  const bb = s.bb ?? m.bb ?? 1;
  const stake = V.STAKES.find(([, b]) => Math.abs(b - bb) < 1e-9) || [bb / 2, bb];
  const bankroll = s.bankroll ?? m.bankroll ?? 30 * 100 * bb;
  const hands = s.hands ?? 100000;
  const sample = source === "custom" ? s.sample ?? 0 : m.hands;
  const doubt = (s.doubt ?? true) && sample > 0;
  const next = V.nextStake(bb);
  const wrNext = s.wrNext ?? +(wr > 0 ? wr * 0.75 : wr).toFixed(1);
  return { source, wr, sd, bb, stake, cur: s.cur ?? m.cur ?? "$", bankroll, hands, sample, doubt, next, wrNext, hph: s.hph ?? (m.hph ? Math.round(m.hph) : null) };
}

function formHtml(x) {
  const m = state.mine || {};
  const opt = (v, label, on) => `<option value="${v}" ${on ? "selected" : ""}>${esc(label)}</option>`;
  const sources = [
    m.wr != null && opt("results", `Your results (${signed(m.wr)}bb)`, x.source === "results"),
    m.adj != null && opt("adjusted", `Without all-in luck (${signed(m.adj)}bb)`, x.source === "adjusted"),
    opt("custom", "Set it", x.source === "custom"),
  ].filter(Boolean).join("");
  const sdNote = m.sd != null ? `Yours is ${Math.round(m.sd)}bb, from your sessions.` : "About 80 to 100 for 6-max no-limit; deeper and looser games swing more.";
  return `<form id="vr-form" class="vr-form">
    <label>Win rate <select name="source">${sources}</select></label>
    <label>bb per 100 hands <input type="number" name="wr" step="0.1" value="${+x.wr.toFixed(2)}" ${x.source === "custom" ? "" : "disabled"}></label>
    <label>Standard deviation <input type="number" name="sd" min="10" max="400" step="1" value="${x.sd}"><small>bb per 100 hands. ${sdNote}</small></label>
    <label>Stake <select name="bb">${V.STAKES.map(([sb, bb]) => opt(bb, stakeText(sb, bb, x.cur), Math.abs(bb - x.bb) < 1e-9)).join("")}</select></label>
    <label>Bankroll <input type="number" name="bankroll" min="0" step="any" value="${+x.bankroll.toFixed(2)}"><small>${buyins(x.bankroll / x.bb)} at ${esc(stakeText(...x.stake, x.cur))}${m.bankroll != null && state.settings.bankroll == null ? ", from the Bankroll tab" : ""}</small></label>
    <label>Hands to play <select name="hands">${V.HAND_COUNTS.map((n) => opt(n, handsText(n), n === x.hands)).join("")}</select></label>
    ${x.source === "custom" ? `<label>Hands it's measured over <input type="number" name="sample" min="0" step="1000" value="${x.sample || ""}" placeholder="0"><small>0 if you're sure of it</small></label>` : ""}
    <label class="check"><input type="checkbox" name="doubt" ${x.doubt ? "checked" : ""} ${x.sample > 0 ? "" : "disabled"}> Allow for how sure the win rate is</label>
    <small class="hint">${x.sample > 0 ? `Measured over ${x.sample.toLocaleString()} hands, so the true win rate could be well off it: each run draws one from that range.` : "Over how many hands the win rate is measured decides how sure it is."}</small>
    <label>Hands an hour <input type="number" name="hph" min="1" step="1" value="${x.hph ?? ""}" placeholder="${m.hph ? Math.round(m.hph) : "30 live, 300+ online"}"></label>
    <label>Win rate a stake up <input type="number" name="wrNext" step="0.1" value="${x.wrNext}"><small>bb per 100 at ${x.next ? esc(stakeText(...x.next, x.cur)) : "the next stake"}. Games get tougher, so it starts at three quarters of yours.</small></label>
    <div class="vr-actions"><button type="button" class="secondary" id="vr-again">Run again</button>
      <button type="button" class="link" id="vr-reset">Back to your numbers</button></div>
  </form>`;
}

function readForm(form) {
  const f = new FormData(form);
  const num = (k) => (f.get(k) === "" || f.get(k) == null ? null : +f.get(k));
  const before = inputs();
  const mine = state.mine || {};
  // A number is only kept when it isn't the one that would be used anyway, so yours (from the
  // Bankroll tab) keep following your results.
  const own = (k, value, auto) => (value == null || (auto != null && Math.abs(value - auto) < 1e-6) ? null : value);
  const s = { ...state.settings };
  s.source = f.get("source");
  if (s.source === "custom") {
    s.wr = num("wr") ?? 0;
    s.sample = num("sample") ?? 0;
  }
  const sd = num("sd");
  s.sd = own("sd", sd > 0 ? sd : null, mine.sd != null ? Math.round(mine.sd) : V.DEFAULT_SD);
  s.bb = own("bb", num("bb"), mine.bb);
  s.bankroll = own("bankroll", num("bankroll"), mine.bankroll ?? (state.settings.bankroll == null ? before.bankroll : null));
  s.hands = num("hands");
  s.doubt = f.get("doubt") === "on" || (f.get("doubt") == null && state.settings.doubt);
  s.hph = own("hph", num("hph"), mine.hph ? Math.round(mine.hph) : null);
  s.wrNext = own("wrNext", num("wrNext"), state.settings.wrNext == null ? before.wrNext : null);
  return s;
}

// ---- Page -----------------------------------------------------------------------------------------

function render() {
  const body = state.root.querySelector("#vr-body");
  const x = inputs();
  body.innerHTML = `
    <div class="vr-grid">
      <aside class="panel vr-settings"><h3>Your game</h3>${formHtml(x)}
        ${state.mine?.sessions ? "" : `<p class="hint">Log sessions or import hands and this starts from your own win rate and bankroll${state.hooks.onOpenBankroll ? ` (<button class="link" id="vr-bankroll">Bankroll</button>)` : ""}.</p>`}</aside>
      <div class="vr-main">
        <div class="pg-kpis" id="vr-kpis"></div>
        <figure class="panel pg-chart"><figcaption><h3 id="vr-title"></h3><small class="meta" id="vr-note"></small></figcaption>
          <div class="pg-plot" id="vr-plot"></div>
          <p class="vr-legend">${[["med", "Typical run"], ["mid", "Middle half of the runs"], ["wide", "90% of the runs"], ["exp", "Expected"], ["run", "Single runs"], ["broke", "Broke"]].map(([k, t]) => `<span><i class="vr-k ${k}"></i>${t}</span>`).join("")}</p></figure>
        <div class="vr-cards">
          <section class="panel" id="vr-rate"></section>
          <section class="panel" id="vr-roll"></section>
          <section class="panel" id="vr-up"></section>
        </div>
      </div>
    </div>`;
  const form = body.querySelector("#vr-form");
  form.addEventListener("change", () => {
    state.settings = readForm(form);
    V.saveSettings(state.settings);
    render();
  });
  form.addEventListener("submit", (e) => e.preventDefault());
  body.querySelector("#vr-again").onclick = () => {
    state.seed++;
    compute();
  };
  body.querySelector("#vr-reset").onclick = () => {
    state.settings = {};
    V.saveSettings(state.settings);
    render();
  };
  const link = body.querySelector("#vr-bankroll");
  if (link) link.onclick = () => state.hooks.onOpenBankroll();
  cardsHtml(x);
  compute();
}

/** Runs the simulation (after the page has drawn, so typing stays quick) and shows it. */
function compute() {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    const x = inputs();
    const roll = x.bankroll / x.bb;
    const se = x.doubt ? V.standardError(x.sd, x.sample) : 0;
    state.sim = { x, roll, se, res: V.simulate({ wr: x.wr, sd: x.sd, hands: x.hands, roll, se, rng: V.seeded(state.seed * 7919) }) };
    kpis();
    drawChart();
  }, 30);
}

function kpis() {
  const { x, roll, se, res } = state.sim;
  const el = state.root.querySelector("#vr-kpis");
  if (!el) return;
  const forever = x.doubt ? V.riskWithDoubt(x.wr, x.sd, roll, se) : V.riskOfRuin(x.wr, x.sd, roll);
  const hours = (n) => (x.hph ? ` · about ${Math.round(n / x.hph).toLocaleString()} hours` : "");
  const tile = (label, value, note, cls = "") => `<div class="pg-tile"><span>${label}</span><b class="${cls}">${value}</b><small>${note}</small></div>`;
  const risky = (p) => (p >= 0.05 ? "down" : p <= 0.01 ? "up" : "");
  el.innerHTML = [
    tile("Risk of ruin", pct(forever), `going broke ever, with ${buyins(roll)}${x.doubt ? " (allowing for the doubt in your win rate)" : ""}`, risky(forever)),
    tile(`Broke within ${handsText(x.hands)}`, pct(res.broke), `of ${V.RUNS.toLocaleString()} simulated runs`, risky(res.broke)),
    tile(`Down after ${handsText(x.hands)}`, pct(res.down), `typical result ${bis(res.final.p50)} buy-ins, 90% of runs between ${bis(res.final.p5)} and ${bis(res.final.p95)}`),
    tile("Worst downswing", buyins(res.drawdown.p50), `in a typical run; 1 run in 20 has ${buyins(res.drawdown.p95)}`),
    tile("Longest stretch without a new high", handsText(res.stretch.p50), `typical${hours(res.stretch.p50)}; 1 run in 20 goes ${handsText(res.stretch.p95)}`),
  ].join("");
  const title = state.root.querySelector("#vr-title");
  if (title) title.textContent = `${handsText(x.hands)} at ${signed(x.wr)}bb per 100, standard deviation ${x.sd}`;
  const note = state.root.querySelector("#vr-note");
  if (note) note.textContent = `in buy-ins (100bb) · ${x.doubt ? `true win rate drawn around ${signed(x.wr)} ± ${se.toFixed(1)}` : "win rate taken as exact"}`;
}

function cardsHtml(x) {
  const body = state.root;
  const roll = x.bankroll / x.bb;
  // Your win rate: how sure it is.
  const rate = body.querySelector("#vr-rate");
  const prove = V.handsToProve(x.wr, x.sd);
  if (x.sample > 0) {
    const [lo, hi] = V.interval(x.wr, x.sd, x.sample);
    rate.innerHTML = `<h3>How sure your win rate is</h3>
      <p>Over ${x.sample.toLocaleString()} hands, ${signed(x.wr)}bb per 100 means the true win rate is between <b>${signed(lo)}</b> and <b>${signed(hi)}</b> 95% of the time.
      ${lo > 0 ? "That's enough hands to say you're a winner." : x.wr > 0 ? `To tell it from breaking even takes about <b>${handsText(prove)}</b>; ${prove > x.sample ? `${handsText(prove - x.sample)} more.` : ""}` : "Over this many hands you can't yet tell a losing player from a winning one."}</p>
      <p class="hint">The win rate without all-in luck is closer to the truth over the same hands: it takes out the biggest swings.</p>`;
  } else {
    rate.innerHTML = `<h3>How sure a win rate is</h3>
      <p>${x.wr > 0 ? `At ${signed(x.wr)}bb per 100 with a standard deviation of ${x.sd}, telling it from breaking even takes about <b>${handsText(prove)}</b>.` : `A win rate of ${signed(x.wr)}bb per 100 is a losing one.`}
      After 10,000 hands it could still be anywhere from ${signed(V.interval(x.wr, x.sd, 10000)[0])} to ${signed(V.interval(x.wr, x.sd, 10000)[1])}.</p>`;
  }
  // The bankroll this stake needs.
  const need = (risk) => V.rollFor(x.wr, x.sd, risk);
  const label = stakeText(...x.stake, x.cur);
  const rollEl = body.querySelector("#vr-roll");
  rollEl.innerHTML = x.wr > 0
    ? `<h3>Bankroll for ${esc(label)}</h3>
      <table class="combos vr-table"><thead><tr><th>Risk of ruin</th><th>Buy-ins</th><th>Bankroll</th></tr></thead><tbody>
      ${[0.1, 0.05, 0.01, 0.001].map((r) => `<tr class="${roll >= need(r) ? "ok" : ""}"><td>${pct(r)}</td><td>${(need(r) / 100).toFixed(0)}</td><td>${esc(B.money(need(r) * x.bb, x.cur, { digits: 0 }))}</td></tr>`).join("")}
      </tbody></table>
      <p class="hint">You have ${buyins(roll)}. These assume your win rate is exact; with doubt about it, the risk is higher (the tile above).</p>`
    : `<h3>Bankroll for ${esc(label)}</h3><p>At a win rate of ${signed(x.wr)}bb per 100, no bankroll is enough: playing long enough loses any of them. Work on the leaks first, or move down.</p>`;
  // Moving up.
  const up = body.querySelector("#vr-up");
  if (!x.next) {
    up.innerHTML = `<h3>Moving up</h3><p>${esc(label)} is the top of the ladder here.</p>`;
    return;
  }
  const nextLabel = stakeText(...x.next, x.cur);
  const mv = V.moveUp({ wr: x.wr, wrNext: x.wrNext, sd: x.sd, bankroll: x.bankroll, bb: x.bb, nextBb: x.next[1] });
  const [five, one] = mv.needs;
  const when = (n) => (n.ready ? "you have it now" : Number.isFinite(n.hands) ? `${esc(B.money(n.short, x.cur, { digits: 0 }))} more: about ${handsText(n.hands)} at your win rate${x.hph ? ` (${Math.round(n.hands / x.hph).toLocaleString()} hours)` : ""}` : "not at today's win rate");
  up.innerHTML = `<h3>Moving up to ${esc(nextLabel)}</h3>
    ${x.wrNext > 0 ? `<p>At ${signed(x.wrNext)}bb per 100 there, ${esc(nextLabel)} needs <b>${esc(B.money(five.money, x.cur, { digits: 0 }))}</b> (${five.buyins.toFixed(0)} buy-ins) for a 5% risk of ruin: ${when(five)}.
      For 1%, ${esc(B.money(one.money, x.cur, { digits: 0 }))} (${one.buyins.toFixed(0)} buy-ins): ${when(one)}.</p>
      <p>With today's bankroll you'd have ${mv.buyinsNext.toFixed(1)} buy-ins there, a ${pct(mv.riskNow)} risk of ruin.</p>
      <p class="hint">Taking a shot with less? Set a stop: move back down if you lose 5 buy-ins of the new stake.</p>`
      : `<p>At ${signed(x.wrNext)}bb per 100 there, no bankroll is enough. Set the win rate you expect at ${esc(nextLabel)} above.</p>`}`;
}

// ---- Chart ----------------------------------------------------------------------------------------

function niceTicks(lo, hi, n = 5) {
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

function drawChart() {
  const el = state.root?.querySelector("#vr-plot");
  if (!el || !state.sim) return;
  const { roll, res } = state.sim;
  const width = Math.max(280, el.clientWidth || 640);
  const height = width < 500 ? 240 : 300;
  const pad = { l: 46, r: 12, t: 10, b: 26 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const bi = (v) => v / 100; // bb to buy-ins
  const all = [...res.bands.p5, ...res.bands.p95, ...res.samples.flat()].map(bi);
  let lo = Math.min(0, ...all);
  let hi = Math.max(0, ...all);
  const floor = -bi(roll);
  if (floor > lo - (hi - lo) * 0.3) lo = Math.min(lo, floor);
  const span = hi - lo || 1;
  lo -= span * 0.04;
  hi += span * 0.04;
  const xmax = res.x.at(-1);
  const X = (hands) => pad.l + (hands / xmax) * w;
  const Y = (v) => pad.t + h - ((v - lo) / (hi - lo)) * h;
  const line = (vals) => vals.map((v, i) => `${i ? "L" : "M"}${X(res.x[i]).toFixed(1)},${Y(bi(v)).toFixed(1)}`).join("");
  const area = (top, bottom) => `${line(top)}${bottom.slice().reverse().map((v, k) => `L${X(res.x[bottom.length - 1 - k]).toFixed(1)},${Y(bi(v)).toFixed(1)}`).join("")}Z`;
  const svg = [`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(`Simulated results: typically ${signed(bi(res.final.p50))} buy-ins after ${handsText(xmax)}`)}">`];
  for (const t of niceTicks(lo, hi)) {
    svg.push(`<line class="pg-grid" x1="${pad.l}" x2="${width - pad.r}" y1="${Y(t)}" y2="${Y(t)}"/>`);
    svg.push(`<text class="pg-tick" x="${pad.l - 6}" y="${Y(t) + 4}" text-anchor="end">${t}</text>`);
  }
  svg.push(`<line class="pg-axis" x1="${pad.l}" x2="${width - pad.r}" y1="${Y(0)}" y2="${Y(0)}"/>`);
  svg.push(`<path class="vr-wide" d="${area(res.bands.p95, res.bands.p5)}"/>`);
  svg.push(`<path class="vr-mid" d="${area(res.bands.p75, res.bands.p25)}"/>`);
  for (const p of res.samples) svg.push(`<path class="vr-run" d="${line(p)}"/>`);
  svg.push(`<path class="vr-exp" d="${line(res.expected)}"/>`);
  svg.push(`<path class="pg-line" d="${line(res.bands.p50)}"/>`);
  if (floor >= lo) {
    svg.push(`<line class="vr-broke" x1="${pad.l}" x2="${width - pad.r}" y1="${Y(floor)}" y2="${Y(floor)}"/>`);
    svg.push(`<text class="pg-tick vr-broke-label" x="${width - pad.r}" y="${Y(floor) - 5}" text-anchor="end">broke</text>`);
  }
  const ticks = niceTicks(0, xmax, Math.max(2, Math.min(6, Math.floor(w / 90))));
  for (const t of ticks) {
    const anchor = t === 0 ? "start" : X(t) > width - pad.r - 30 ? "end" : "middle";
    svg.push(`<text class="pg-tick" x="${X(t)}" y="${height - 6}" text-anchor="${anchor}">${t >= 1e6 ? `${t / 1e6}M` : t >= 1000 ? `${t / 1000}k` : t}</text>`);
  }
  svg.push("</svg>");
  el.innerHTML = svg.join("");
}
