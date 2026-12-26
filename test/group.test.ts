/** Who ends up in a group, and who doesn't. */
import test from "node:test";
import assert from "node:assert/strict";
import { group, mutual, nameGroups, tie, type Artist } from "../src/lib/build.ts";
import { adjacency } from "../src/lib/layout.ts";

const artist = (id: number): Artist => ({
  id, name: `A${id}`, plays: 100 - id, image: "", tags: [],
  r: 10, cluster: -1, similar: [], x: 0, y: 0,
});

test("artists with no links stay ungrouped, however many there are", () => {
  const artists = Array.from({ length: 8 }, (_, i) => artist(i));
  const edges = [
    { a: 0, b: 1, w: 1 },
    { a: 1, b: 2, w: 1 },
    { a: 0, b: 2, w: 1 },
  ];
  const clusters = group(artists, adjacency(artists.length, edges));
  assert.equal(clusters.length, 1);
  assert.equal(clusters[0].size, 3);
  assert.deepEqual(artists.slice(3).map((a) => a.cluster), [-1, -1, -1, -1, -1]);
});

test("a star isn't a perfect match for everyone who is close to it", () => {
  const pairs = mutual([
    new Map([[1, 1], [2, 0.8]]), // the star, closest to 1
    new Map([[0, 1]]),
    new Map([[0, 1]]),
    new Map(), // nothing on file, so only the star's side could count
  ]);
  assert.equal(pairs.get("0:1"), 1);
  assert.equal(pairs.get("0:2"), 0.9);
});

test("habits place an unknown artist, and are not called similarity", () => {
  const artists = Array.from({ length: 3 }, (_, i) => artist(i));
  const edges = tie(artists, {
    pairs: new Map([["0:1", 0.9]]),
    habits: new Map([["0:2", 0.5]]),
    unasked: new Set(),
  });
  assert.equal(edges.length, 2);
  assert.equal(artists[2].byHabit, true);
  assert.deepEqual(artists[2].similar, [{ id: 0, score: 0.5 }]);
  // The known artist's own list stays free of it.
  assert.deepEqual(artists[0].similar, [{ id: 1, score: 0.9 }]);
  assert.equal(artists[0].byHabit, undefined);
});

test("a genre names one group only, the one it suits best", () => {
  const artists = Array.from({ length: 6 }, (_, i) => artist(i));
  const link = (a: number, b: number) => ({ a, b, w: 1 });
  const clusters = group(artists, adjacency(6, [
    link(0, 1), link(1, 2), link(0, 2), link(3, 4), link(4, 5), link(3, 5),
  ]));
  nameGroups(clusters, artists, [
    ["indie rock"], ["indie rock"], ["indie rock"],
    ["indie rock", "britpop"], ["indie rock", "britpop"], ["pop"],
  ]);
  assert.deepEqual(clusters.map((c) => c.label).sort(), ["britpop", "indie rock"]);
});
