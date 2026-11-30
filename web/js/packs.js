// The bundled preflop charts (web/data/preflop/), each read once and shared by every tab. A chart
// is up to a megabyte of JSON, and the Drill, Play, the Preflop solver, the Range builder and the
// range explorer used to read and keep a copy each. Nothing may change a loaded chart.

const BASE = "data/preflop";
let indexPromise = null;
const files = new Map();

/**
 * The charts' index entries, [{id, name, file, description}]: empty if it can't be read, and
 * then read again the next time it's asked for (a phone may have lost its connection).
 */
export function loadPackIndex() {
  indexPromise ??= fetch(`${BASE}/index.json`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`index.json: HTTP ${r.status}`))))
    .then((x) => x.packs || []);
  return indexPromise.catch(() => {
    indexPromise = null;
    return [];
  });
}

/** One chart file, read once. Rejects with "<file>: HTTP <status>" when it can't be read. */
export function loadPackFile(file) {
  if (!files.has(file)) {
    const p = fetch(`${BASE}/${file}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${file}: HTTP ${r.status}`))));
    files.set(file, p);
    p.catch(() => files.delete(file));
  }
  return files.get(file);
}
