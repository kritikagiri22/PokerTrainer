// The Tilt tab: how well you play each session of your imported hands, and whether big pots,
// being stuck, long sessions or the time of day make you play worse (tilt.js), with your own rules
// for when to stop, which the Live tab warns you about.

import * as T from "./tilt.js";
import * as B from "./bankroll.js";
import * as D from "./handdata.js";
import * as P from "./progress.js";
import { cardsHtml } from "./cards.js";

const PREFS = "pokertrainer.tiltview.v1";
const RANGES = [["30d", "30 days"], ["90d", "90 days"], ["all", "All time"]];
const PAGE = 20;
const VERDICT = { worse: "Worse", better: "Better", same: "About the same", few: "Too few hands yet" };
const GRADE = { A: "A-game", B: "B-game", C: "C-game" };

const state = {
  root: null,
  hooks: {},
  rows: [],
  all: [], // every session from your hands (tilt.js sessionsOf)
  report: null,
  data: T.loadTilt(),
  notes: {}, // the Bankroll tab's tags and notes, by session id
  range: "all",
  open: null, // the session shown in full
  shown: PAGE,
  message: "",
  loading: true,
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const plural = (n, word, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const f1 = (x) => (x == null ? "–" : (Math.round(x * 10) / 10).toFixed(1));
const signed = (x, d = 1) => (x == null ? "–" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(d)}`);
const points = (x) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(Math.round(x * 100))}`;
const dateText = (t) => new Date(t).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const timeText = (t) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
function hoursText(mins) {
  const m = Math.max(1, Math.round(mins));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) || "{}");
    if (RANGES.some(([id]) => id === p.range)) state.range = p.range;
  } catch {}
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ range: state.range }));
  } catch {}
}

/** hooks: {onOpenHand(key), onShow(view)} */
export async function initTilt(root, hooks = {}) {
  state.root = root;
  state.hooks = hooks;
  loadPrefs();
  root.innerHTML = `<div class="tiltview"><div id="tl-body"><p class="hint">Reading your hands…</p></div></div>`;
  root.addEventListener("click", onClick);
  root.addEventListener("submit", onSubmit);
  D.onHandsChange(() => {
    if (root.isConnected && !root.hidden) refreshTilt();
  });
  let resize;
  window.addEventListener("resize", () => {
    clearTimeout(resize);
    resize = setTimeout(() => root.isConnected && !root.hidden && drawCharts(), 150);
  });
  await refreshTilt();
}

/** Reads your hands, rules and tags again and redraws. */
export async function refreshTilt() {
  if (!state.root) return;
  state.data = T.loadTilt();
  state.notes = B.loadBankroll().notes;
  let rows = [];
  try {
    rows = await D.loadRows();
  } catch {}
  state.rows = rows;
  state.all = T.sessionsOf(rows);
  state.loading = false;
  measure();
  render();
}

/** The report for the sessions in the window, by your rules; keeps its findings for the Live tab. */
function measure() {
  const { from } = P.rangeBounds(state.range, Date.now(), state.all.reduce((m, s) => Math.min(m, s.t), Date.now()));
  const list = state.range === "all" ? state.all : state.all.filter((s) => s.t >= from);
  state.report = T.tiltReport(list, state.data.rules);
  // Findings come from all your hands, whatever the window, so the Live tab's warnings don't
  // change with it.
  const whole = state.range === "all" ? state.report : T.tiltReport(state.all, state.data.rules);
  if (whole.hands) {
    state.data.found = T.findingsOf(whole);
    T.saveTilt(state.data);
  }
}

// ---- Page --------------------------------------------------------------------------------------

function render() {
  const body = state.root.querySelector("#tl-body");
  if (!body) return;
  const r = state.report;
  const msg = state.message;
  state.message = "";
  if (!state.all.length) {
    body.innerHTML = `${msg ? `<p class="hd-notice">${esc(msg)}</p>` : ""}
      <section class="panel tl-start">
        <h3>Tilt and session quality</h3>
        <p>Import your hand histories in the <b>Hands</b> tab and this tab measures how well you play each session, and whether you play
          worse after a big loss or a bad beat, when you're stuck, late in a long session or at some time of day. It compares how many hands
          you play and the EV your decisions lose against the solver in each of those spots with your usual play.</p>
        <div class="br-actions"><button class="primary" data-go="hands">Import hands</button></div>
      </section>
      ${rulesHtml()}`;
    return;
  }
  body.innerHTML = `
    ${msg ? `<p class="hd-notice">${esc(msg)}</p>` : ""}
    <div class="pg-filters"><div class="tabs">${RANGES.map(([id, label]) => `<button data-range="${id}" class="${state.range === id ? "active" : ""}">${label}</button>`).join("")}</div>
      <span class="meta">${plural(r.hands, "hand")} in ${plural(r.sessions.length, "session")}</span></div>
    ${r.hands ? `
    <section class="panel tl-found">${findingsHtml(r)}</section>
    <div class="pg-kpis">${kpisHtml(r)}</div>
    <section class="panel">${statesHtml(r)}</section>
    <section class="panel">${hoursHtml(r)}</section>
    <section class="panel">${timesHtml(r)}</section>
    <section class="panel">${sessionsHtml(r)}</section>
    ${tagsHtml(r)}` : `<section class="panel"><p class="hint">No sessions in this window. Pick a longer one.</p></section>`}
    ${rulesHtml()}`;
  drawCharts();
}

/** The main findings, as sentences. */
function findingsHtml(r) {
  const out = [];
  const enough = r.base.graded >= T.MIN_HANDS;
  for (const s of r.states) {
    if (s.cmp.verdict === "worse") out.push(`<li class="worse"><b>${esc(s.when)}</b>, you ${worseText(s.cmp, r.base)}.</li>`);
  }
  if (r.drop) {
    const d = r.drop;
    const over = r.rules.maxHours > d.hours ? ` Your limit is ${T.hoursLabel(r.rules.maxHours)}: ${T.hoursLabel(d.hours)} would fit your play better.` : "";
    out.push(`<li class="worse"><b>Your play drops after ${T.hoursLabel(d.hours)}:</b> ${changeText(d.after, d.before, d.cmp)}.${over}</li>`);
  }
  const cost = r.cost;
  if (cost > 0) out.push(`<li>Playing worse in those spots cost you about <b>${f1(cost)}bb</b>${moneyOf(cost, r)} in EV, on top of your usual mistakes.</li>`);
  const better = r.states.filter((s) => s.cmp.verdict === "better");
  if (better.length) out.push(`<li class="better">You play better than usual ${better.map((s) => esc(s.when.charAt(0).toLowerCase() + s.when.slice(1))).join(", and ")}.</li>`);
  const c = r.sessions.filter((s) => s.grade === "C").length;
  if (c) out.push(`<li>${c} of your ${plural(r.sessions.filter((s) => s.grade).length, "graded session")} ${c === 1 ? "was" : "were"} <b>C-game</b>: more lost preflop than chance explains. They're marked below.</li>`);
  if (!out.length || (out.length === 1 && c)) {
    const none = enough && r.states.some((s) => s.cmp.verdict !== "few")
      ? "No sign of tilt in these hands: after big pots, when stuck and late in your sessions you play about as well as usual."
      : `Not enough hands to tell yet: each comparison needs ${T.MIN_HANDS} graded hands on both sides. Keep importing your hands.`;
    out.unshift(`<li>${none}</li>`);
  }
  return `<h3>How you play under pressure</h3><ul class="tl-list">${out.join("")}</ul>`;
}

/** "play more hands (VPIP 33% against 14%) and lose 1.9 bb/100 more preflop". */
function worseText(cmp, base) {
  const parts = [];
  if (cmp.looser) parts.push(`play more hands (VPIP ${points(cmp.vpip)} points)`);
  if (cmp.worsePre) parts.push(`lose ${f1(cmp.pre)} bb/100 more to preflop mistakes (usually ${f1(base.pre)})`);
  if (cmp.worsePost) parts.push(`lose ${f1(cmp.post)} bb more per 100 analyzed hands after the flop`);
  return parts.join(" and ") || "play worse";
}

/** "VPIP 30% against 17% before, 8.5 bb/100 lost preflop against 5.6". */
function changeText(after, before, cmp) {
  const parts = [];
  if (cmp.looser || cmp.tighter) parts.push(`VPIP ${pct(after.vpip)} against ${pct(before.vpip)} before`);
  if (cmp.worsePre || cmp.betterPre) parts.push(`${f1(after.pre)} bb/100 lost preflop against ${f1(before.pre)}`);
  if (cmp.worsePost) parts.push(`${f1(after.post)} bb per 100 analyzed hands lost after the flop against ${f1(before.post)}`);
  return parts.join(", ");
}

function moneyOf(bb, r) {
  const main = mainStake(r);
  return main ? ` (${B.money(bb * main.bb, main.cur)} at ${esc(B.stakesLabel(main.sb, main.bb, main.cur))})` : "";
}

/** The stake most of the window's hands were played at. */
function mainStake(r) {
  const n = new Map();
  for (const s of r.sessions) {
    const k = `${s.cur}|${s.bb}`;
    const cur = n.get(k) || { cur: s.cur, bb: s.bb, sb: s.bb / 2, hands: 0 };
    cur.hands += s.hands.length;
    n.set(k, cur);
  }
  return [...n.values()].sort((a, b) => b.hands - a.hands)[0] || null;
}

function kpisHtml(r) {
  const graded = r.sessions.filter((s) => s.grade);
  const count = (g) => graded.filter((s) => s.grade === g).length;
  const cost = r.cost;
  return `
    <div class="pg-tile"><span>Your usual play</span><b>${pct(r.base.vpip)} / ${pct(r.base.pfr)}</b><small>VPIP / PFR, ${f1(r.base.pre)} bb/100 lost preflop</small></div>
    <div class="pg-tile"><span>Sessions</span><b>${graded.length ? `${count("A")} · ${count("B")} · ${count("C")}` : "–"}</b><small>${graded.length ? "A\u2011game · B\u2011game · C\u2011game" : `need ${T.MIN_SESSION} graded hands each`}</small></div>
    <div class="pg-tile"><span>Cost of playing worse</span><b>${cost > 0 ? `${f1(cost)}bb` : "–"}</b><small>${cost > 0 ? `EV lost beyond your usual${moneyOf(cost, r)}` : "none measured"}</small></div>
    <div class="pg-tile"><span>After the flop</span><b>${r.all.analyzed ? f1(r.all.post) : "–"}</b><small>${r.all.analyzed ? `bb lost per 100 analyzed hands (${plural(r.all.analyzed, "hand")})` : "analyze hands in the Hands tab"}</small></div>`;
}

function verdictHtml(cmp) {
  return `<span class="tl-verdict ${cmp.verdict}">${VERDICT[cmp.verdict]}</span>`;
}

/** What a verdict rests on, in a few words: "VPIP +16, +0.4 bb/100". */
function effectText(cmp) {
  if (cmp.verdict === "few") return "";
  const parts = [`VPIP ${points(cmp.vpip)}`, `${signed(cmp.pre)} bb/100 preflop`];
  if (cmp.post != null) parts.push(`${signed(cmp.post)} after the flop`);
  return parts.join(", ");
}

/** A row of a stats table. `post` adds the after-the-flop column (when any hand was analyzed). */
function statRow(label, detail, s, cmp, post) {
  return `<tr>
    <td><b>${esc(label)}</b>${detail ? `<small>${esc(detail)}</small>` : ""}<small class="tl-phone">${plural(s.n, "hand")}</small></td>
    <td>${s.n.toLocaleString()}</td>
    <td>${s.n ? `${pct(s.vpip)}<span class="tl-pfr"> / ${pct(s.pfr)}</span>` : "–"}</td>
    <td>${s.graded ? f1(s.pre) : "–"}</td>
    ${post ? `<td>${s.analyzed ? `${f1(s.post)} <small>${plural(s.analyzed, "hand")}</small>` : "–"}</td>` : ""}
    <td>${cmp ? `${verdictHtml(cmp)}${cmp.verdict !== "few" ? `<small class="tl-effect">${esc(effectText(cmp))}</small>` : ""}` : ""}</td>
  </tr>`;
}

function head(first, post) {
  return `<thead><tr><th>${esc(first)}</th><th>Hands</th><th>VPIP<span class="tl-pfr"> / PFR</span></th><th>Lost preflop<small>bb/100</small></th>
    ${post ? "<th>After the flop<small>bb per 100 analyzed</small></th>" : ""}<th>Against your usual</th></tr></thead>`;
}

/** A stats table: its first column's heading and [label, detail, stats, cmp] rows. */
function statTable(first, rows, r) {
  const post = r.all.analyzed > 0;
  return `<div class="scroll"><table class="combos tl-table${post ? " post" : ""}">${head(first, post)}<tbody>
    ${rows.map(([label, detail, s, cmp]) => statRow(label, detail, s, cmp, post)).join("")}
  </tbody></table></div>`;
}

function statesHtml(r) {
  return `<h3>When you play worse</h3>
    <p class="meta">How you play in each spot, against your usual play (the hands in none of them). The verdict takes each spot on its own: a
      hand can be in two at once (a big loss often leaves you stuck), so each one's difference leaves the others out. Worse means more hands
      played or more EV lost than chance explains.</p>
    ${statTable("", [["Your usual play", "hands in none of the spots below", r.base, null], ...r.states.map((s) => [s.label, s.detail, s.stats, s.cmp])], r)}`;
}

function hoursHtml(r) {
  const d = r.drop;
  const text = d
    ? `Your play drops after <b>${T.hoursLabel(d.hours)}</b>: ${changeText(d.after, d.before, d.cmp)}.`
    : r.hours.filter((h) => h.stats.graded >= T.MIN_HANDS).length >= 2
      ? "Your play holds up as your sessions go on: no hour stands out from the others."
      : "Not enough hands deep into your sessions yet to tell whether your play drops as they go on.";
  return `<h3>Over a session</h3>
    <p>${text}</p>
    <div class="pg-charts tl-charts">
      <figure class="pg-chart"><figcaption><b>Lost to preflop mistakes</b><small class="meta">bb/100, by hours into the session</small></figcaption>
        <div class="pg-plot" data-chart="pre"></div></figure>
      <figure class="pg-chart"><figcaption><b>Hands played (VPIP)</b><small class="meta">by hours into the session</small></figcaption>
        <div class="pg-plot" data-chart="vpip"></div></figure>
    </div>
    ${statTable("Into the session", r.hours.map((h) => [hourLabel(h), "", h.stats, h.cmp]), r)}
    <p class="meta">Each row is against your hands at every other point of your sessions. The line across each chart is your play over all of them.</p>`;
}

const hourLabel = (h) => (h.to === Infinity ? `${h.from} hours on` : `${h.from} to ${h.to} hour${h.to === 1 ? "" : "s"}`);

function timesHtml(r) {
  return `<h3>Time of day</h3>
    ${statTable("When", r.times.map((t) => [t.label, `${clockLabel(t.from)} to ${clockLabel(t.to)}`, t.stats, t.cmp]), r)}
    <p class="meta">Each by the time you played the hand, against your hands at other times.</p>`;
}

const clockLabel = (h) => new Date(2026, 0, 1, h % 24).toLocaleTimeString(undefined, { hour: "numeric" });

// ---- Sessions ------------------------------------------------------------------------------------

function sessionsHtml(r) {
  const list = r.sessions.slice(0, state.shown);
  return `<h3>Your sessions <small>${plural(r.sessions.length, "session")}, the newest first</small></h3>
    <p class="meta">A session's grade compares the EV it lost preflop with your play in all your sessions: <b>C-game</b> lost more than chance
      explains, <b>A-game</b> less, and the rest are <b>B-game</b>. Sessions with fewer than ${T.MIN_SESSION} graded hands aren't graded.</p>
    <div class="scroll"><table class="combos tl-sessions"><thead><tr><th>Session</th><th>Hands</th><th>Result</th><th>VPIP / PFR</th>
      <th>Lost preflop<small>bb/100</small></th><th>Big pots</th><th>Grade</th></tr></thead><tbody>
      ${list.map((s) => sessionRow(s, r)).join("")}
    </tbody></table></div>
    ${r.sessions.length > state.shown ? `<button class="secondary" data-more="1">Show ${Math.min(PAGE, r.sessions.length - state.shown)} more</button>` : ""}`;
}

function sessionRow(s, r) {
  const open = state.open === s.id;
  const tags = state.notes[s.id]?.tags || [];
  const lost = s.triggers.filter((t) => t.kind === "loss").length;
  const beats = s.triggers.filter((t) => t.kind === "beat").length;
  const won = s.triggers.filter((t) => t.kind === "win").length;
  const pots = [lost && `${lost} lost`, beats && `${beats} bad beat${beats === 1 ? "" : "s"}`, won && `${won} won`].filter(Boolean).join(", ") || "–";
  return `<tr class="tl-srow ${open ? "chosen" : ""}" data-session="${esc(s.id)}" tabindex="0">
      <td><b>${esc(dateText(s.t))}</b> <span class="meta">${esc(timeText(s.t))} · ${esc(hoursText(s.mins))}</span><small>${esc(s.site)} · ${esc(s.label)}${tags.length ? ` · ${esc(tags.join(", "))}` : ""}</small></td>
      <td>${s.hands.length}</td>
      <td class="${s.netBb > 0 ? "pos" : s.netBb < 0 ? "neg" : ""}">${signed(s.netBb, 1)}bb</td>
      <td>${pct(s.stats.vpip)} / ${pct(s.stats.pfr)}</td>
      <td>${s.stats.graded ? f1(s.stats.pre) : "–"}</td>
      <td>${esc(pots)}</td>
      <td>${s.grade ? `<span class="tl-grade g${s.grade}">${GRADE[s.grade]}</span>` : `<span class="meta">–</span>`}</td>
    </tr>
    ${open ? `<tr class="tl-detail"><td colspan="7">${sessionDetailHtml(s, r)}</td></tr>` : ""}`;
}

function sessionDetailHtml(s, r) {
  const rules = r.rules;
  const tags = state.notes[s.id]?.tags || [];
  const pots = s.triggers.map((t) => {
    const next = s.hands.slice(t.i + 1, t.i + 1 + rules.after);
    const st = T.statsOf(next);
    const kind = t.kind === "beat" ? "Bad beat" : t.kind === "loss" ? "Lost" : "Won";
    const h = s.hands[t.i];
    const after = next.length ? `next ${plural(next.length, "hand")}: VPIP ${pct(st.vpip)}${st.graded ? `, ${f1(st.pre)} bb/100 lost preflop` : ""}` : "the last hand of the session";
    return `<li><span class="tl-mark ${t.kind}" aria-hidden="true"></span><b>${kind} ${Math.abs(Math.round(t.net))}bb</b> ${h.cards ? cardsHtml(h.cards) : ""}
      <span class="meta">hand ${t.i + 1}, ${esc(timeText(t.t))}</span> <button class="link" data-hand="${esc(t.key)}">Open</button>
      <small class="tl-after">${esc(after.charAt(0).toUpperCase() + after.slice(1))}</small></li>`;
  });
  const costly = s.hands.filter((h) => h.pre + (h.post || 0) > 0).sort((a, b) => b.pre + (b.post || 0) - (a.pre + (a.post || 0))).slice(0, 5);
  return `<div class="tl-session">
    <figure class="pg-chart"><figcaption><b>Your result through the session</b><small class="meta">bb, hand by hand</small></figcaption>
      <div class="pg-plot" data-chart="session"></div>
      <div class="tl-legend">${legendHtml(s, rules)}</div></figure>
    <div class="tl-cols">
      <div><h4>Big pots</h4>${pots.length ? `<ul class="tl-pots">${pots.join("")}</ul>` : `<p class="meta">No pot of ${rules.bigPot}bb or more this session.</p>`}</div>
      <div><h4>Costliest decisions</h4>${costly.length ? `<ul class="tl-pots">${costly.map((h) => `<li><b>${f1(h.pre + (h.post || 0))}bb</b> ${h.cards ? cardsHtml(h.cards) : ""}
        <span class="meta">hand ${h.i + 1}, ${esc(h.pos)}${h.post == null ? ", preflop" : ""}</span> <button class="link" data-hand="${esc(h.key)}">Open</button></li>`).join("")}</ul>` : `<p class="meta">No mistakes the solver graded.</p>`}</div>
    </div>
    <div class="tl-tagrow"><span class="meta">How did you feel? Your tags go to the Bankroll tab too.</span>
      <div class="lv-tags">${B.TAGS.map((t) => `<button data-tag="${esc(t)}" data-sid="${esc(s.id)}" class="${tags.includes(t) ? "active" : ""}">${esc(t)}</button>`).join("")}</div></div>
  </div>`;
}

/** The session chart's legend: the line, and only the marks and shading this session has. */
function legendHtml(s, rules) {
  const has = (kind) => s.triggers.some((t) => t.kind === kind);
  return [
    `<span><i class="tl-key line"></i>Result</span>`,
    has("loss") && `<span><i class="tl-mark loss"></i>Big pot lost</span>`,
    has("beat") && `<span><i class="tl-mark beat"></i>Bad beat</span>`,
    has("win") && `<span><i class="tl-mark win"></i>Big pot won</span>`,
    (has("loss") || has("beat")) && `<span><i class="tl-key band"></i>The ${rules.after} hands after a loss</span>`,
    s.mins >= rules.maxHours * 60 && `<span><i class="tl-key late"></i>Past ${T.hoursLabel(rules.maxHours)}</span>`,
  ].filter(Boolean).join("");
}

function tagsHtml(r) {
  const tags = T.tagReport(r, state.notes);
  if (!tags.length) {
    return `<section class="panel"><h3>Your read and the solver's</h3>
      <p class="meta">Tag your sessions with how you felt (A-game, Tired, Tilted, Distracted…) when you open one above or in the Bankroll tab,
        and this compares the sessions you tagged with the rest.</p></section>`;
  }
  return `<section class="panel"><h3>Your read and the solver's</h3>
    <p class="meta">The sessions you tagged, against your other sessions: does the solver agree with how you felt?</p>
    ${statTable("Your tag", tags.map((t) => [t.tag, `${plural(t.sessions, "session")}${t.grades.A + t.grades.B + t.grades.C ? ` · graded ${["A", "B", "C"].map((g) => `${t.grades[g]} ${g}`).join(", ")}` : ""}`, t.stats, t.cmp]), r)}</section>`;
}

// ---- Rules -------------------------------------------------------------------------------------

function rulesHtml() {
  const r = state.data.rules;
  return `<section class="panel tl-rules"><h3>Your rules</h3>
    <form id="tl-rules">
      <label>Stop-loss<span><input name="stopLoss" type="number" inputmode="decimal" min="0.5" max="20" step="0.5" value="${r.stopLoss}"> buy-ins</span></label>
      <label>Longest session<span><input name="maxHours" type="number" inputmode="decimal" min="0.5" max="24" step="0.5" value="${r.maxHours}"> hours</span></label>
      <label>A big pot<span><input name="bigPot" type="number" inputmode="numeric" min="5" max="500" step="5" value="${r.bigPot}"> bb or more</span></label>
      <label>Watch the next<span><input name="after" type="number" inputmode="numeric" min="5" max="200" step="5" value="${r.after}"> hands after one</span></label>
      <button class="primary" type="submit">Save</button>
    </form>
    <p class="meta">A buy-in is 100 big blinds. The spots above use these, and the <b>Live</b> tab warns you during a session when you're past your
      stop-loss or your longest session, or just lost a big pot, with what your own hands show about your play then.</p></section>`;
}

// ---- Charts ------------------------------------------------------------------------------------

function ticks(max) {
  if (!(max > 0)) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = [];
  for (let v = 0; v <= max + step * 0.999; v += step) out.push(+v.toFixed(6));
  return out;
}

function drawCharts() {
  const r = state.report;
  if (!r?.hands) return;
  const pre = state.root.querySelector('[data-chart="pre"]');
  const vpip = state.root.querySelector('[data-chart="vpip"]');
  if (pre) columns(pre, r.hours, { value: (h) => (h.stats.graded >= 10 ? h.stats.pre : null), usual: r.all.pre, fmt: (v) => `${f1(v)} bb/100`, tick: (v) => String(v), short: f1 });
  if (vpip) columns(vpip, r.hours, { value: (h) => (h.stats.n >= 10 ? h.stats.vpip * 100 : null), usual: r.all.vpip * 100, fmt: (v) => `${Math.round(v)}% VPIP`, tick: (v) => `${v}%`, short: (v) => `${Math.round(v)}%` });
  const session = state.root.querySelector('[data-chart="session"]');
  const s = r.sessions.find((x) => x.id === state.open);
  if (session && s) timeline(session, s, r.rules);
}

/** Columns by hour into the session, with a dashed line at your play over all of them. */
function columns(el, hours, spec) {
  const width = Math.max(260, el.clientWidth || 360);
  const height = 170;
  const pad = { l: 40, r: 52, t: 10, b: 26 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const vals = hours.map(spec.value);
  const yTicks = ticks(Math.max(spec.usual, ...vals.filter((v) => v != null)) * 1.05);
  const yMax = yTicks.at(-1);
  const n = hours.length;
  const x = (i) => pad.l + (i + 0.5) * (w / n);
  const y = (v) => pad.t + h - (v / yMax) * h;
  const svg = [`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" tabindex="0" aria-label="${esc(
    hours.map((hr, i) => `${hourLabel(hr)}: ${vals[i] == null ? "too few hands" : spec.fmt(vals[i])}`).join("; "))}">`];
  for (const t of yTicks) {
    svg.push(`<line class="pg-grid" x1="${pad.l}" x2="${width - pad.r}" y1="${y(t)}" y2="${y(t)}"/>`);
    svg.push(`<text class="pg-tick" x="${pad.l - 6}" y="${y(t) + 4}" text-anchor="end">${spec.tick(t)}</text>`);
  }
  svg.push(`<line class="pg-axis" x1="${pad.l}" x2="${width - pad.r}" y1="${y(0)}" y2="${y(0)}"/>`);
  hours.forEach((hr, i) => {
    svg.push(`<text class="pg-tick" x="${x(i)}" y="${height - 8}" text-anchor="middle">${hr.to === Infinity ? `${hr.from}h+` : `${hr.from}–${hr.to}h`}</text>`);
  });
  const bw = Math.min(24, w / n - 2);
  vals.forEach((v, i) => {
    if (v == null) return;
    const top = y(v);
    const bottom = y(0);
    const r = Math.min(4, bw / 2, bottom - top);
    const x0 = x(i) - bw / 2;
    svg.push(`<path class="pg-col" data-i="${i}" d="M${x0},${bottom} L${x0},${top + r} Q${x0},${top} ${x0 + r},${top} L${x0 + bw - r},${top} Q${x0 + bw},${top} ${x0 + bw},${top + r} L${x0 + bw},${bottom} Z"/>`);
  });
  svg.push(`<line class="tl-usual" x1="${pad.l}" x2="${width - pad.r}" y1="${y(spec.usual)}" y2="${y(spec.usual)}"/>`);
  svg.push(`<text class="pg-tick tl-usual-label" x="${width - pad.r + 6}" y="${y(spec.usual) + 4}">all ${esc(spec.short(spec.usual))}</text>`);
  svg.push(`<rect x="${pad.l}" y="0" width="${w}" height="${height}" fill="transparent"/>`);
  svg.push("</svg>");
  el.innerHTML = `${svg.join("")}<div class="pg-tip" hidden></div>`;
  hover(el, width, pad, n, x, (i) => {
    const hr = hours[i];
    return [vals[i] == null ? "Too few hands" : spec.fmt(vals[i]), hourLabel(hr), `${plural(hr.stats.n, "hand")} · ${VERDICT[hr.cmp.verdict].toLowerCase()}`];
  });
}

/** Your result hand by hand through one session, with its big pots and the hands after them. */
function timeline(el, s, rules) {
  const width = Math.max(260, el.clientWidth || 520);
  const height = 190;
  const pad = { l: 48, r: 12, t: 12, b: 26 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const run = [];
  let total = 0;
  for (const hd of s.hands) {
    total += hd.net;
    run.push(total);
  }
  const lo = Math.min(0, ...run);
  const hi = Math.max(0, ...run);
  const span = hi - lo || 1;
  const step = ticks(span)[1] || 1;
  const yLo = Math.floor(lo / step) * step;
  const yHi = Math.ceil(hi / step) * step || step;
  const n = s.hands.length;
  const x = (i) => pad.l + (n === 1 ? w / 2 : (i / (n - 1)) * w);
  const y = (v) => pad.t + h - ((v - yLo) / (yHi - yLo)) * h;
  const svg = [`<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" tabindex="0" aria-label="${esc(
    `Result through the session: ${signed(total, 1)}bb after ${plural(n, "hand")}, ${plural(s.triggers.length, "big pot")}`)}">`];
  // The hands after each big loss or bad beat, and the part past your longest session.
  const lateAt = s.hands.findIndex((hd) => hd.mins >= rules.maxHours * 60);
  if (lateAt >= 0) svg.push(`<rect class="tl-late" x="${x(lateAt)}" y="${pad.t}" width="${x(n - 1) - x(lateAt)}" height="${h}"/>`);
  s.states.forEach((st, i) => {
    if ((st.afterLoss || st.afterBeat) && !(s.states[i - 1]?.afterLoss || s.states[i - 1]?.afterBeat)) {
      let j = i;
      while (j + 1 < n && (s.states[j + 1].afterLoss || s.states[j + 1].afterBeat)) j++;
      const x0 = x(Math.max(0, i - 0.5));
      svg.push(`<rect class="tl-band" x="${x0}" y="${pad.t}" width="${Math.max(2, x(Math.min(n - 1, j + 0.5)) - x0)}" height="${h}"/>`);
    }
  });
  for (let v = yLo; v <= yHi + step / 2; v += step) {
    svg.push(`<line class="pg-grid" x1="${pad.l}" x2="${width - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`);
    svg.push(`<text class="pg-tick" x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`);
  }
  svg.push(`<line class="pg-axis" x1="${pad.l}" x2="${width - pad.r}" y1="${y(0)}" y2="${y(0)}"/>`);
  const labels = Math.min(5, n);
  for (let k = 0; k < labels; k++) {
    const i = labels === 1 ? 0 : Math.round((k / (labels - 1)) * (n - 1));
    svg.push(`<text class="pg-tick" x="${x(i)}" y="${height - 8}" text-anchor="${k === 0 ? "start" : k === labels - 1 ? "end" : "middle"}">${i + 1}</text>`);
  }
  svg.push(`<path class="pg-line" d="M${run.map((v, i) => `${x(i)},${y(v)}`).join(" L")}"/>`);
  for (const t of s.triggers) {
    const cx = x(t.i);
    const cy = y(run[t.i]);
    svg.push(t.kind === "win"
      ? `<path class="tl-mark win" d="M${cx},${cy - 6} L${cx + 6},${cy + 4} L${cx - 6},${cy + 4} Z"/>`
      : t.kind === "loss"
        ? `<path class="tl-mark loss" d="M${cx},${cy + 6} L${cx + 6},${cy - 4} L${cx - 6},${cy - 4} Z"/>`
        : `<rect class="tl-mark beat" x="${cx - 5}" y="${cy - 5}" width="10" height="10" transform="rotate(45 ${cx} ${cy})"/>`);
  }
  svg.push(`<line class="pg-cross" x1="0" x2="0" y1="${pad.t}" y2="${pad.t + h}" visibility="hidden"/>`);
  svg.push(`<rect x="${pad.l}" y="0" width="${w}" height="${height}" fill="transparent"/>`);
  svg.push("</svg>");
  el.innerHTML = `${svg.join("")}<div class="pg-tip" hidden></div>`;
  hover(el, width, pad, n, x, (i) => {
    const hd = s.hands[i];
    const t = s.triggers.find((tr) => tr.i === i);
    return [`${signed(run[i], 1)}bb`, `Hand ${i + 1}, ${timeText(hd.t)}: ${signed(hd.net, 1)}bb`,
      t ? (t.kind === "beat" ? "A bad beat" : t.kind === "loss" ? "A big pot lost" : "A big pot won") : hd.pre > 0 ? `${f1(hd.pre)}bb lost preflop` : ""];
  }, true);
}

/** A tooltip that follows the pointer to the nearest point: `lines(i)` gives its three lines. */
function hover(el, width, pad, n, x, lines, cross = false) {
  const svgEl = el.querySelector("svg");
  const tip = el.querySelector(".pg-tip");
  const line = el.querySelector(".pg-cross");
  let focus = -1;
  const show = (i) => {
    if (i < 0 || i >= n) return;
    focus = i;
    if (cross && line) {
      line.setAttribute("x1", x(i));
      line.setAttribute("x2", x(i));
      line.setAttribute("visibility", "visible");
    }
    el.querySelectorAll(".pg-col").forEach((c) => c.classList.toggle("hover", +c.dataset.i === i));
    const [a, b, c] = lines(i);
    tip.replaceChildren();
    const strong = document.createElement("b");
    strong.textContent = a;
    const when = document.createElement("span");
    when.textContent = b;
    const more = document.createElement("small");
    more.textContent = c || "";
    tip.append(strong, when, more);
    tip.hidden = false;
    tip.style.left = `${Math.min(Math.max(0, x(i) + 10), width - 170)}px`;
    tip.style.top = `${pad.t}px`;
  };
  const hide = () => {
    tip.hidden = true;
    line?.setAttribute("visibility", "hidden");
    el.querySelectorAll(".pg-col.hover").forEach((c) => c.classList.remove("hover"));
  };
  const nearest = (evt) => {
    const box = svgEl.getBoundingClientRect();
    const px = ((evt.clientX - box.left) / box.width) * width;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    return best;
  };
  svgEl.addEventListener("pointermove", (e) => show(nearest(e)));
  svgEl.addEventListener("pointerleave", hide);
  svgEl.addEventListener("focus", () => show(focus >= 0 ? focus : n - 1));
  svgEl.addEventListener("blur", hide);
  svgEl.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") show(Math.min(n - 1, focus + 1));
    else if (e.key === "ArrowLeft") show(Math.max(0, focus - 1));
    else return;
    e.preventDefault();
  });
}

// ---- Events ------------------------------------------------------------------------------------

function onClick(e) {
  const t = e.target;
  const range = t.closest("[data-range]");
  if (range) {
    state.range = range.dataset.range;
    state.shown = PAGE;
    savePrefs();
    measure();
    render();
    return;
  }
  const go = t.closest("[data-go]");
  if (go) return state.hooks.onShow?.(go.dataset.go);
  const hand = t.closest("[data-hand]");
  if (hand) return state.hooks.onOpenHand?.(hand.dataset.hand);
  const tag = t.closest("[data-tag]");
  if (tag) return toggleTag(tag.dataset.sid, tag.dataset.tag);
  if (t.closest("[data-more]")) {
    state.shown += PAGE;
    render();
    return;
  }
  const row = t.closest("tr[data-session]");
  if (row) {
    state.open = state.open === row.dataset.session ? null : row.dataset.session;
    render();
    state.root.querySelector(`tr[data-session="${CSS.escape(row.dataset.session)}"]`)?.focus({ preventScroll: true });
  }
}

function onSubmit(e) {
  if (e.target.id !== "tl-rules") return;
  e.preventDefault();
  const f = new FormData(e.target);
  state.data.rules = T.cleanRules(Object.fromEntries(f.entries()));
  state.message = T.saveTilt(state.data) ? "Rules saved." : "Your browser didn't let this page save your rules.";
  if (state.all.length) measure();
  render();
}

function toggleTag(id, tag) {
  const data = B.loadBankroll();
  const cur = data.notes[id] || { tags: [], note: "" };
  cur.tags = cur.tags.includes(tag) ? cur.tags.filter((x) => x !== tag) : [...cur.tags, tag];
  data.notes[id] = cur;
  if (!B.saveBankroll(data)) state.message = "Your browser didn't let this page save your tags.";
  state.notes = data.notes;
  render();
}

// Keyboard: Enter or Space on a session row opens it.
document.addEventListener("keydown", (e) => {
  if (!state.root || state.root.hidden || (e.key !== "Enter" && e.key !== " ")) return;
  const row = e.target.closest?.("tr[data-session]");
  if (!row || !state.root.contains(row)) return;
  e.preventDefault();
  row.click();
});
