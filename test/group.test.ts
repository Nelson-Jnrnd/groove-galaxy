/** Who ends up in a group, and who doesn't. */
import test from "node:test";
import assert from "node:assert/strict";
import { group, type Artist } from "../src/lib/build.ts";
import { adjacency } from "../src/lib/layout.ts";

const artist = (id: number): Artist => ({
  id, name: `A${id}`, plays: 100 - id, url: "", image: "", tags: [],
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
