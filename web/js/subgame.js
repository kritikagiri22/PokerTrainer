// The turn and the river of a library flop, hand by hand. The library stores every flop
// decision and a report of every turn card; to see each hand's strategy on a turn card, the
// Library tab asks pt-server to solve the turn and river from the ranges the flop line leaves
// (one bet size a street, so it takes well under a second) and browses that solve.

const ROUND = 1e4;

async function api(path, body) {
  let res;
  try {
    res = await fetch(`api/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("no-server");
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(res.status === 404 || res.status === 405 || res.status === 501 ? "no-server" : `HTTP ${res.status}`);
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * Both ranges after a flop line that goes to the turn: how often each combo plays it, from
 * the library's reach. `node` is the flop decision and `action` the index of the action that
 * ends the flop. Returns {oop: [[combo, weight]], ip: [...]}, combos in the solution's suits.
 */
export function lineRanges(sol, node, action) {
  const key = [...node.path, node.labels[action]].join(" / ");
  const reach = sol.reach.get(key);
  if (!reach) throw new Error(`No reach for ${key}`);
  const out = {};
  for (const p of ["oop", "ip"]) {
    out[p] = [];
    sol.hands[p].forEach((combo, i) => {
      const w = Math.round(reach[p][i] * ROUND) / ROUND;
      if (w > 0) out[p].push([combo, Math.min(1, w)]);
    });
  }
  return out;
}

/** A range as postflop-solver reads it, combo by combo: "AsKh,AsQh:0.25,...". */
export function rangeText(combos) {
  return combos.map(([c, w]) => (w >= 1 ? c : `${c}:${w}`)).join(",");
}

/**
 * The turn as a spot of its own, for pt-server: the library spot's sizes and rake, the pot and
 * stacks after the flop line, and the ranges it leaves. `report` is the line's turn report.
 */
export function turnSpot(spot, sol, node, action, report) {
  const ranges = lineRanges(sol, node, action);
  const put = (report.pot_bb - spot.pot_bb) / 2; // each player put in the same on the flop
  return {
    id: `${spot.id}_turn`,
    oop: spot.oop,
    ip: spot.ip,
    ranges: { oop: rangeText(ranges.oop), ip: rangeText(ranges.ip) },
    pot_bb: report.pot_bb,
    stack_bb: Math.round((spot.stack_bb - put) * 100) / 100,
    bets: spot.bets,
    rake: spot.rake || { rate: 0, cap_bb: 0 },
  };
}

/**
 * Solves (or finds) the turn and river for a spot and a 4-card board on pt-server. `extra` can
 * hold a player type ({profile: {player, profile}}, as /api/profile): the solve is then the best
 * play against it.
 */
export function solveSubgame(spot, board, extra = {}) {
  return api("subgame", { spot, board, ...extra });
}

/**
 * A node of a subgame solve: {type: "decision" | "chance" | "terminal", ...} as pt-server's
 * /api/node. Solves it again if the server has let it go (with `sub.opts`, the solve's `extra`).
 */
export async function subgameNode(sub, history) {
  try {
    return await api("subgame/node", { key: sub.key, history });
  } catch (e) {
    if (e.status !== 409) throw e;
    const again = await solveSubgame(sub.spot, sub.board, sub.opts || {});
    sub.key = again.key;
    return api("subgame/node", { key: sub.key, history });
  }
}
