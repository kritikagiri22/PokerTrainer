// Tests for the shared preflop charts (web/js/packs.js): each file is read once for every tab, and
// a failed read is tried again.
//
// Run from the repo root with: node --test "tests/*.test.mjs"

import { test } from "node:test";
import assert from "node:assert/strict";

let calls = [];
let offline = false;
globalThis.fetch = async (url) => {
  calls.push(url);
  if (offline) throw new TypeError("Failed to fetch");
  if (url.endsWith("index.json")) return { ok: true, status: 200, json: async () => ({ packs: [{ id: "a", name: "A", file: "a.json" }] }) };
  if (url.endsWith("a.json")) return { ok: true, status: 200, json: async () => ({ id: "a", spots: [] }) };
  return { ok: false, status: 404, json: async () => ({}) };
};

const K = await import(new URL("../web/js/packs.js", import.meta.url));

test("a failed index read gives no charts and is tried again", async () => {
  offline = true;
  assert.deepEqual(await K.loadPackIndex(), []);
  offline = false;
  calls = [];
  assert.deepEqual(await K.loadPackIndex(), [{ id: "a", name: "A", file: "a.json" }]);
  assert.equal(calls.length, 1);
  // Read once, then shared.
  await Promise.all([K.loadPackIndex(), K.loadPackIndex()]);
  assert.equal(calls.length, 1);
});

test("a chart file is read once and shared; a missing one rejects and is tried again", async () => {
  calls = [];
  const [x, y] = await Promise.all([K.loadPackFile("a.json"), K.loadPackFile("a.json")]);
  assert.equal(x, y);
  assert.equal(calls.length, 1);
  await assert.rejects(K.loadPackFile("b.json"), /b\.json: HTTP 404/);
  await assert.rejects(K.loadPackFile("b.json"), /b\.json: HTTP 404/);
  assert.equal(calls.filter((u) => u.endsWith("b.json")).length, 2);
});
