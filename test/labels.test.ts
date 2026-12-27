/** Names on the canvas: which are drawn when there isn't room for all. */
import test from "node:test";
import assert from "node:assert/strict";
import { fitLabels, insideX, shorten, type LabelBox } from "../src/lib/labels.ts";

const box = (x: number, priority: number, always = false): LabelBox => ({
  x,
  y: 0,
  width: 40,
  height: 12,
  priority,
  always,
});

test("names with room between them are all drawn, in the order given", () => {
  const labels = [box(0, 1), box(100, 3), box(200, 2)];
  assert.deepEqual(fitLabels(labels), labels);
});

test("where two names collide, the more important one is drawn", () => {
  const small = box(0, 1);
  const big = box(20, 5);
  assert.deepEqual(fitLabels([small, big]), [big]);
});

test("a name dropped for lack of room doesn't block the next one", () => {
  const a = box(0, 3);
  const dropped = box(30, 2);
  const c = box(60, 1);
  assert.deepEqual(fitLabels([a, dropped, c]), [a, c]);
});

test("the artist being looked at is always named, and others give way", () => {
  const big = box(0, 9);
  const looked = box(10, 1, true);
  assert.deepEqual(fitLabels([big, looked]), [looked]);
});

test("names stacked vertically don't count as colliding", () => {
  const above = box(0, 1);
  const below = { ...box(0, 1), y: 20 };
  assert.equal(fitLabels([above, below]).length, 2);
});

test("a long name is cut by whole characters, a short one is left alone", () => {
  assert.equal(shorten("Justice"), "Justice");
  assert.equal(shorten("abcdefghij", 5), "abcd…");
  assert.equal(shorten("🎵🎵🎵🎵", 3), "🎵🎵…");
});

test("a name near an edge is moved inside, one off the canvas is not", () => {
  assert.equal(insideX(200, 100, 400), 200);
  assert.equal(insideX(10, 100, 400), 56);
  assert.equal(insideX(395, 100, 400), 344);
  assert.equal(insideX(-20, 100, 400), -20);
  assert.equal(insideX(10, 900, 400), 200);
});

test("a name with no room below its bubble may go somewhere else", () => {
  const first = box(0, 3);
  const moved = { ...box(10, 2), elsewhere: [{ x: 10, y: 0 }, { x: 10, y: -30 }] };
  assert.deepEqual(fitLabels([first, moved]).map((l) => l.y), [0, -30]);
});
