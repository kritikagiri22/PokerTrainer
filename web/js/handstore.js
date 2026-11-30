// Imported hands and their postflop analyses, kept in the browser's IndexedDB: a few thousand
// hands are too much for localStorage. Where IndexedDB isn't there (some private windows),
// they're kept in memory for this visit only.
//
// Stores:
//   hands     the parsed hands (web/js/hhparse.js), keyed by "site|hand number"
//   analysis  {key, chart, t, spot, board, decisions (with the solver's node at each), reason}

const DB_NAME = "pokertrainer.hands";
const VERSION = 1;
const memory = { hands: new Map(), analysis: new Map() };
let dbPromise = null;
let persistent = true;

function openDb() {
  dbPromise ??= new Promise((resolve) => {
    const fallback = () => {
      persistent = false;
      resolve(null);
    };
    if (typeof indexedDB === "undefined") return fallback();
    let req;
    try {
      req = indexedDB.open(DB_NAME, VERSION);
    } catch {
      return fallback();
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of ["hands", "analysis"]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = fallback;
    req.onblocked = fallback;
  });
  return dbPromise;
}

/** Whether hands outlive this visit. */
export async function isPersistent() {
  await openDb();
  return persistent;
}

function request(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("The browser refused to save the hands."));
  });
}

async function all(store) {
  const db = await openDb();
  if (!db) return [...memory[store].values()];
  return request(db.transaction(store).objectStore(store).getAll());
}

export const loadHands = () => all("hands");
export const loadAnalyses = () => all("analysis");

/** How many hands are stored, without reading them. */
export async function countHands() {
  const db = await openDb();
  if (!db) return memory.hands.size;
  return request(db.transaction("hands").objectStore("hands").count());
}

/** Saves hands that aren't stored yet. Returns how many were new. */
export async function addHands(hands) {
  const db = await openDb();
  if (!db) {
    let added = 0;
    for (const h of hands) {
      if (memory.hands.has(h.key)) continue;
      memory.hands.set(h.key, h);
      added++;
    }
    return added;
  }
  const have = new Set(await request(db.transaction("hands").objectStore("hands").getAllKeys()));
  const fresh = hands.filter((h) => !have.has(h.key));
  if (!fresh.length) return 0;
  const tx = db.transaction("hands", "readwrite");
  const store = tx.objectStore("hands");
  for (const h of fresh) store.put(h);
  await done(tx);
  return fresh.length;
}

export async function saveAnalysis(a) {
  const db = await openDb();
  if (!db) {
    memory.analysis.set(a.key, a);
    return;
  }
  const tx = db.transaction("analysis", "readwrite");
  tx.objectStore("analysis").put(a);
  await done(tx);
}

/** Deletes some hands and their analyses (a live hand you're logging again, say). */
export async function deleteHands(keys) {
  const db = await openDb();
  for (const k of keys) {
    memory.hands.delete(k);
    memory.analysis.delete(k);
  }
  if (!db || !keys.length) return;
  const tx = db.transaction(["hands", "analysis"], "readwrite");
  for (const k of keys) {
    tx.objectStore("hands").delete(k);
    tx.objectStore("analysis").delete(k);
  }
  await done(tx);
}

/** Deletes every hand and analysis. */
export async function clearHands() {
  const db = await openDb();
  memory.hands.clear();
  memory.analysis.clear();
  if (!db) return;
  const tx = db.transaction(["hands", "analysis"], "readwrite");
  tx.objectStore("hands").clear();
  tx.objectStore("analysis").clear();
  await done(tx);
}
