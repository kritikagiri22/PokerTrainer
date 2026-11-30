// Variance and bankroll math: how far a real win rate swings, the chance of going broke, the
// bankroll a stake needs and how long it takes to build the roll for the next one. Results are
// modeled as a random walk: every 100 hands add a normal amount with mean `wr` (bb per 100 hands)
// and standard deviation `sd` (bb per 100 hands). That's the usual model for cash games; it
// leaves out tilt and game changes, so treat the numbers as a floor on how wild real swings are.

export const STORE = "pokertrainer.variance.v1";
export const DEFAULT_SD = 90; // bb per 100 hands: typical for 6-max no-limit hold'em
export const HAND_COUNTS = [10000, 50000, 100000, 250000, 1000000];
export const RUNS = 1000;
export const SAMPLE_PATHS = 20;
export const POINTS = 120; // checkpoints along the x axis of the chart

/** The usual stake ladder, by big blind. */
export const STAKES = [
  [0.01, 0.02], [0.02, 0.05], [0.05, 0.1], [0.1, 0.25], [0.25, 0.5], [0.5, 1], [1, 2], [1, 3], [2, 5],
  [5, 10], [10, 20], [25, 50], [50, 100],
];

/** The stake after the one with big blind `bb`: [sb, bb], or null at the top of the ladder. */
export function nextStake(bb) {
  return STAKES.find(([, b]) => b > bb * 1.01) || null;
}

// ---- Normal distribution ----------------------------------------------------------------------

/** The standard normal CDF (Abramowitz and Stegun 7.1.26, error under 1.5e-7). */
export function phi(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** A standard normal draw (Box-Muller). */
export function gauss(rng = Math.random) {
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** A seeded random number generator (mulberry32), for repeatable runs. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Closed forms -----------------------------------------------------------------------------

/**
 * The chance of ever losing `roll` big blinds playing forever at a win rate of `wr` and a
 * standard deviation of `sd` (both bb per 100 hands): exp(-2 wr roll / sd^2). Certain for a
 * win rate of zero or less.
 */
export function riskOfRuin(wr, sd, roll) {
  if (!(roll > 0)) return 1;
  if (!(wr > 0)) return 1;
  return Math.exp((-2 * wr * roll) / (sd * sd));
}

/** The bankroll in bb that keeps the risk of ruin at `risk`: Infinity for a win rate of zero or less. */
export function rollFor(wr, sd, risk) {
  if (!(wr > 0)) return Infinity;
  return (-(sd * sd) * Math.log(risk)) / (2 * wr);
}

/** The standard error of a win rate measured over `hands` hands, in bb per 100. */
export function standardError(sd, hands) {
  return hands > 0 ? sd / Math.sqrt(hands / 100) : Infinity;
}

/** The range the true win rate is in, 95% of the time, after measuring `wr` over `hands` hands. */
export function interval(wr, sd, hands, z = 1.96) {
  const se = standardError(sd, hands);
  return [wr - z * se, wr + z * se];
}

/** Hands until a win rate of `wr` is told apart from breaking even, 95% of the time. */
export function handsToProve(wr, sd, z = 1.96) {
  if (!(wr > 0)) return Infinity;
  return 100 * ((z * sd) / wr) ** 2;
}

/** The chance of being down after `hands` hands. */
export function chanceDown(wr, sd, hands) {
  if (!(hands > 0)) return 0.5;
  return phi((-wr * Math.sqrt(hands / 100)) / sd);
}

/**
 * The risk of ruin when the win rate itself is only known to within a standard error `se`: the
 * average over the win rates it could be. Any chance that you're not a winner is a chance of
 * going broke, so this is never below the chance that the true win rate is zero or less.
 */
export function riskWithDoubt(wr, sd, roll, se) {
  if (!(se > 0) || !Number.isFinite(se)) return riskOfRuin(wr, sd, roll);
  const steps = 400;
  let total = 0;
  let weight = 0;
  for (let i = 0; i <= steps; i++) {
    const z = -6 + (12 * i) / steps;
    const w = Math.exp(-(z * z) / 2);
    total += w * riskOfRuin(wr + z * se, sd, roll);
    weight += w;
  }
  return total / weight;
}

// ---- Simulation -------------------------------------------------------------------------------

function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

/**
 * Plays `runs` stretches of `hands` hands at a win rate of `wr` and a standard deviation of
 * `sd` (bb per 100 hands). With `roll` (bb), a run that loses it is broke and stops. With `se`,
 * each run's true win rate is drawn around `wr` with that standard error, for how sure you
 * can be of it. Returns, in bb:
 *   x          hands at each checkpoint of the chart
 *   bands      {p5, p25, p50, p75, p95}: the result at each checkpoint
 *   expected   the expected result at each checkpoint
 *   samples    the first few runs, for the chart
 *   broke      the share of runs that went broke
 *   brokeBy    {hands: share}: went broke within 10%, 25% and 50% of the hands
 *   down       the share of runs that end down
 *   final      {p5, p50, p95, mean} of the end result
 *   drawdown   {p50, p95}: the biggest drop from a high, in bb
 *   stretch    {p50, p95}: the most hands without a new high
 */
export function simulate({ wr, sd, hands, runs = RUNS, roll = null, se = 0, rng = Math.random, points = POINTS, samples = SAMPLE_PATHS }) {
  // Blocks of at least 100 hands, at most 2,000 of them: fine enough for drawdowns and fast.
  const block = Math.max(100, Math.ceil(hands / 2000 / 100) * 100);
  const blocks = Math.max(1, Math.round(hands / block));
  const step = Math.max(1, Math.floor(blocks / points));
  const x = [];
  for (let b = 0; b <= blocks; b += step) x.push(b * block);
  if (x.at(-1) !== blocks * block) x.push(blocks * block);
  const at = new Map(x.map((h, i) => [h / block, i]));
  const grid = x.map(() => new Float64Array(runs));
  const paths = [];
  const finals = new Float64Array(runs);
  const drawdowns = new Float64Array(runs);
  const stretches = new Float64Array(runs);
  let broke = 0;
  const brokeAt = [];
  const blockSd = sd * Math.sqrt(block / 100);
  for (let r = 0; r < runs; r++) {
    const rate = wr + (se > 0 ? se * gauss(rng) : 0);
    const mean = (rate * block) / 100;
    let v = 0;
    let high = 0;
    let highAt = 0;
    let dd = 0;
    let longest = 0;
    let dead = false;
    const path = r < samples ? [0] : null;
    grid[0][r] = 0;
    for (let b = 1; b <= blocks; b++) {
      if (!dead) {
        v += mean + blockSd * gauss(rng);
        if (roll != null && v <= -roll) {
          v = -roll;
          dead = true;
          broke++;
          brokeAt.push(b * block);
        }
        if (v > high) {
          high = v;
          highAt = b;
        }
        dd = Math.max(dd, high - v);
        longest = Math.max(longest, b - highAt);
      }
      const i = at.get(b);
      if (i != null) {
        grid[i][r] = v;
        if (path) path.push(v);
      }
    }
    finals[r] = v;
    drawdowns[r] = dd;
    stretches[r] = longest * block;
    if (path) paths.push(path);
  }
  const bands = { p5: [], p25: [], p50: [], p75: [], p95: [] };
  for (const col of grid) {
    const s = Float64Array.from(col).sort();
    bands.p5.push(quantile(s, 0.05));
    bands.p25.push(quantile(s, 0.25));
    bands.p50.push(quantile(s, 0.5));
    bands.p75.push(quantile(s, 0.75));
    bands.p95.push(quantile(s, 0.95));
  }
  const sortedFinals = Float64Array.from(finals).sort();
  const sortedDd = Float64Array.from(drawdowns).sort();
  const sortedSt = Float64Array.from(stretches).sort();
  const within = (share) => brokeAt.filter((h) => h <= hands * share).length / runs;
  return {
    block, x, bands, samples: paths,
    expected: x.map((h) => (wr * h) / 100),
    broke: broke / runs,
    brokeBy: { 0.1: within(0.1), 0.25: within(0.25), 0.5: within(0.5) },
    down: finals.reduce((n, f) => n + (f < 0 ? 1 : 0), 0) / runs,
    final: { p5: quantile(sortedFinals, 0.05), p50: quantile(sortedFinals, 0.5), p95: quantile(sortedFinals, 0.95), mean: finals.reduce((a, b) => a + b, 0) / runs },
    drawdown: { p50: quantile(sortedDd, 0.5), p95: quantile(sortedDd, 0.95) },
    stretch: { p50: quantile(sortedSt, 0.5), p95: quantile(sortedSt, 0.95) },
  };
}

// ---- Moving up --------------------------------------------------------------------------------

/**
 * What it takes to move up from a stake with big blind `bb` to one with big blind `nextBb`, with
 * `bankroll` in money: the bankroll the next stake needs at each risk of ruin, in money and in
 * buy-ins (100 big blinds), the risk of ruin there with today's bankroll, and the hands at
 * today's stake (win rate `wr`) to win the difference.
 */
export function moveUp({ wr, wrNext, sd, bankroll, bb, nextBb, risks = [0.05, 0.01] }) {
  const rollNext = bankroll / nextBb;
  const needs = risks.map((risk) => {
    const bbNeeded = rollFor(wrNext, sd, risk);
    const money = bbNeeded * nextBb;
    const short = Math.max(0, money - bankroll);
    const perHand = (wr / 100) * bb;
    return {
      risk,
      money,
      buyins: bbNeeded / 100,
      short,
      ready: short === 0,
      hands: short === 0 ? 0 : perHand > 0 ? short / perHand : Infinity,
    };
  });
  return { rollNext, buyinsNext: rollNext / 100, riskNow: riskOfRuin(wrNext, sd, rollNext), needs };
}

// ---- Your numbers -----------------------------------------------------------------------------

/**
 * The numbers the simulator starts from, out of the Bankroll tab's totals: {wr, adj, sd, hands,
 * hph, bb, cur, label, bankroll}. Missing ones are null.
 */
export function fromResults({ rates, stakes = [], bankroll = null, handsPerHour = null }) {
  const main = stakes[0] || null;
  return {
    wr: rates?.per100 ?? null,
    adj: rates?.adjPer100 ?? null,
    sd: rates?.stdev100 ?? null,
    hands: rates?.hands || 0,
    hph: handsPerHour,
    bb: main?.bb ?? null,
    cur: main?.cur ?? "",
    label: main?.label ?? "",
    bankroll,
  };
}

/** Hands an hour from sessions with both a hand count and a length. */
export function handsPerHour(sessions) {
  const both = sessions.filter((s) => s.hands > 0 && s.mins > 0);
  const mins = both.reduce((n, s) => n + s.mins, 0);
  return mins >= 60 ? both.reduce((n, s) => n + s.hands, 0) / (mins / 60) : null;
}

export function loadSettings(storage = globalThis.localStorage) {
  try {
    const s = JSON.parse(storage?.getItem(STORE) || "null");
    return s && typeof s === "object" ? s : {};
  } catch {
    return {};
  }
}

export function saveSettings(s, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE, JSON.stringify(s));
  } catch {}
}
