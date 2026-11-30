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
