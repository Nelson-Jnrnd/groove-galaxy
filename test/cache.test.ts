/** What the cache gives up first when it runs out of room. */
import test from "node:test";
import assert from "node:assert/strict";
import { evictionOrder, isFresh, TTL, type Entry, type Kind } from "../src/lib/cache.ts";

let clock = 1_000;
const entry = (kind: Kind, key: string, bytes = 1024): Entry<unknown> => ({
  key,
  kind,
  value: null,
  storedAt: clock,
  usedAt: clock++,
  bytes,
});

test("nothing is dropped while the store is inside both budgets", () => {
  const entries = [entry("similar", "a"), entry("art", "b")];
  assert.deepEqual(evictionOrder(entries, { maxEntries: 10, maxBytes: 1e6 }), []);
});

test("covers and styles are spent before what the map is built on", () => {
  const entries = [
    entry("similar", "similar:justice"),
    entry("who", "who:justice"),
    entry("tags", "tags:justice"),
    entry("art", "art:justice"),
  ];
  assert.deepEqual(evictionOrder(entries, { maxEntries: 1, maxBytes: 1e9 }), [
    "art:justice",
    "tags:justice",
    "who:justice",
  ]);
});

test("within one kind the least recently used goes first", () => {
  const old = entry("art", "art:old");
  const recent = entry("art", "art:recent");
  const doomed = evictionOrder([recent, old], { maxEntries: 1, maxBytes: 1e9 });
  assert.deepEqual(doomed, ["art:old"]);
});

test("a byte budget is enforced even when the entry count is fine", () => {
  const entries = [
    entry("similar", "similar:big", 5_000),
    entry("art", "art:huge", 900_000),
  ];
  const doomed = evictionOrder(entries, { maxEntries: 1000, maxBytes: 100_000 });
  assert.deepEqual(doomed, ["art:huge"]);
});

test("entries written before sizes were recorded are still accounted for", () => {
  const legacy: Entry<unknown> = {
    key: "art:legacy",
    kind: "art",
    value: null,
    storedAt: 1,
    usedAt: 1,
  };
  assert.deepEqual(evictionOrder([legacy], { maxEntries: 10, maxBytes: 100 }), [
    "art:legacy",
  ]);
});

/* ─── how long an answer is trusted ──────────────────────────────────── */

const DAY = 24 * 3600e3;

test("an answer is trusted for as long as its kind allows", () => {
  const tags = { kind: "tags" as const, value: ["house"], storedAt: 0 };
  assert.equal(isFresh(tags, TTL.tags), true);
  assert.equal(isFresh(tags, TTL.tags + 1), false);
});

test("an empty answer is only trusted for a day", () => {
  for (const [kind, value] of [["tags", []], ["art", ""], ["listeners", 0], ["similar", []], ["who", { id: "" }]] as const) {
    assert.equal(isFresh({ kind, value, storedAt: 0 }, DAY), true, kind);
    assert.equal(isFresh({ kind, value, storedAt: 0 }, DAY + 1), false, kind);
  }
});
