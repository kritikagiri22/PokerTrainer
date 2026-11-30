// The library's spots in a <select>: grouped by pot, the ones that come up most first.

const POTS = [["srp", "Single-raised pots"], ["3bp", "3-bet pots"], ["4bp", "4-bet pots"]];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** "20.5%" for a spot's share of the flops you see, with one decimal under 10%. */
export function shareText(share) {
  return `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;
}

/** The spots grouped by pot type, for any order they come in. */
export function spotGroups(spots) {
  const known = new Set(POTS.map(([t]) => t));
  const byShare = (list) => list.slice().sort((a, b) => (b.share || 0) - (a.share || 0));
  return [...POTS.map(([t, label]) => [label, byShare(spots.filter((s) => s.pot_type === t))]), ["Other spots", spots.filter((s) => !known.has(s.pot_type))]]
    .filter(([, list]) => list.length);
}

/** A spot's name without the pot, which its group already says: "BTN vs BB". */
export function shortName(spot) {
  return spot.pot_type ? spot.name.split(",")[0] : spot.name;
}

/** <optgroup>s of <option value="spot id">, each with how often the spot comes up. */
export function spotOptions(spots) {
  return spotGroups(spots)
    .map(([label, list]) => `<optgroup label="${label}">${list
      .map((s) => `<option value="${s.id}">${esc(shortName(s))}${s.share ? ` · ${shareText(s.share)} of flops` : ""}</option>`)
      .join("")}</optgroup>`)
    .join("");
}

/** The stack depths the spots come at, smallest first. */
export function spotDepths(spots) {
  return [...new Set(spots.map((s) => s.depth_bb ?? 100))].sort((a, b) => a - b);
}

const depthWords = (bb) => `${Math.round(bb * 10) / 10}bb`;

/**
 * A depth <select> that filters a spot <select>: picking a depth lists that depth's spots and keeps
 * the same seats and pot when that depth has them. With one depth the depth picker hides.
 * `onSpot(id)` runs when the chosen spot changes. Returns {setSpot(id), depth()}.
 */
export function depthPicker(depthSel, spotSel, spots, onSpot) {
  const depths = spotDepths(spots);
  const label = depthSel.closest("label") || depthSel;
  label.style.display = depths.length < 2 ? "none" : "";
  const count = (d) => spots.filter((s) => (s.depth_bb ?? 100) === d).length;
  depthSel.innerHTML = depths.map((d) => `<option value="${d}">${depthWords(d)} · ${count(d)} ${count(d) === 1 ? "spot" : "spots"}</option>`).join("");
  let depth = depths.includes(100) ? 100 : depths[0];
  const fill = () => {
    spotSel.innerHTML = spotOptions(spots.filter((s) => (s.depth_bb ?? 100) === depth));
  };
  const setDepth = (d, family) => {
    depth = d;
    depthSel.value = String(d);
    fill();
    const same = spots.find((s) => (s.depth_bb ?? 100) === d && s.family === family);
    if (same) spotSel.value = same.id;
    return spotSel.value;
  };
  depthSel.onchange = () => {
    const family = spots.find((s) => s.id === spotSel.value)?.family;
    onSpot(setDepth(Number(depthSel.value), family));
  };
  spotSel.onchange = () => onSpot(spotSel.value);
  fill();
  depthSel.value = String(depth);
  return {
    setSpot(id) {
      const spot = spots.find((s) => s.id === id);
      if (!spot) return;
      if ((spot.depth_bb ?? 100) !== depth) setDepth(spot.depth_bb ?? 100, spot.family);
      spotSel.value = id;
    },
    depth: () => depth,
  };
}
