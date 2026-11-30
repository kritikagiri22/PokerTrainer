// Your rules against tilt, and the Live tab's warnings when a session breaks them. Kept apart from
// tilt.js (which measures your play in your hands) so the Live tab can load it on its own.
//
// Kept in localStorage (pokertrainer.tilt.v1): {rules, found}. `rules` are yours: a stop-loss in
// buy-ins of 100bb, the longest session you want to play, the pot that counts as big and how many
// hands after one to watch. `found` is what the Tilt tab's last report found about your play
// (tilt.js findingsOf), so the warnings can say what your own hands show.

export const STORE = "pokertrainer.tilt.v1";
export const RULES = { stopLoss: 2, maxHours: 3, bigPot: 30, after: 20 };
const LIMITS = { stopLoss: [0.5, 20], maxHours: [0.5, 24], bigPot: [5, 500], after: [5, 200] };
const HOUR = 60;

const r1 = (x) => Math.round(x * 10) / 10;

export const hoursLabel = (h) => `${r1(h)} hour${h === 1 ? "" : "s"}`;

// ---- Storage -----------------------------------------------------------------------------------

/** Your rules, each kept within sensible bounds. */
export function cleanRules(r = {}) {
  const out = {};
  for (const [k, def] of Object.entries(RULES)) {
    const v = +r[k];
    const [lo, hi] = LIMITS[k];
    out[k] = Number.isFinite(v) && v > 0 ? Math.min(hi, Math.max(lo, k === "after" || k === "bigPot" ? Math.round(v) : v)) : def;
  }
  return out;
}

export function loadTilt(storage = globalThis.localStorage) {
  let d = null;
  try {
    d = JSON.parse(storage?.getItem(STORE) || "null");
  } catch {}
  return { rules: cleanRules(d?.rules), found: d?.found && typeof d.found === "object" ? d.found : null };
}

export function saveTilt(data, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE, JSON.stringify({ rules: cleanRules(data.rules), found: data.found || null }));
    return true;
  } catch {
    return false;
  }
}

// ---- The Live tab -------------------------------------------------------------------------------

/**
 * Warnings for a live session (live.js session) by your rules: [{id, text}]. `lastNet` is the
 * result of the last hand you logged, in bb (null if none), `now` the time.
 */
export function liveWarnings(session, { rules = RULES, found = null, lastNet = null, now = Date.now() } = {}) {
  rules = cleanRules(rules);
  if (!session) return [];
  const out = [];
  const bought = session.buyins.reduce((t, b) => t + b.amount, 0);
  const downBb = (bought - session.stack) / session.bb;
  if (downBb >= rules.stopLoss * 100) {
    out.push({ id: "stop", text: `You're down ${r1(downBb / 100)} buy-ins, past your stop-loss of ${rules.stopLoss}. Time to stand up?` });
  }
  const mins = (now - session.t) / 60000;
  if (mins >= rules.maxHours * HOUR) {
    const why = found?.drop && found.drop.hours <= rules.maxHours ? ` Your hands show you play worse after ${hoursLabel(found.drop.hours)}.` : "";
    out.push({ id: "time", text: `You've played ${hoursLabel(Math.floor((mins / HOUR) * 2) / 2)}, past your limit of ${hoursLabel(rules.maxHours)}.${why}` });
  } else if (found?.drop && mins >= found.drop.hours * HOUR) {
    out.push({ id: "drop", text: `${hoursLabel(found.drop.hours)} in: your hands show you play worse from here on. Stay sharp or call it a night.` });
  }
  if (lastNet != null && lastNet <= -rules.bigPot) {
    const a = found?.afterLoss;
    const why = a ? ` After a big loss you usually play ${a.looser ? `looser (VPIP ${Math.round(a.vpip * 100)}% against ${Math.round(a.baseVpip * 100)}%) and ` : ""}worse for ${rules.after} hands.` : "";
    out.push({ id: "loss", text: `That pot cost you ${Math.round(-lastNet)}bb.${why} Take a breath before the next one.` });
  }
  return out;
}
