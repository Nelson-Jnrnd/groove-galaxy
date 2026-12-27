/**
 * The neighbours that ship with the page: reading them, and whether the
 * files hold together.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findGenre, type GenreFile, type MoreFile } from "../src/lib/genres.ts";
import { SHARDS, shardOf, shelved, type Shelf } from "../src/lib/shelf.ts";

const read = (name: string) =>
  JSON.parse(readFileSync(new URL(`../public/${name}.json`, import.meta.url), "utf8"));
const shelves = new Map<string, Shelf>(SHARDS.map((s) => [s, read(`similar/${s}`)]));

const small: Shelf = {
  styles: ["downtempo", "electro"],
  names: [["b1", "Air", 9, [0, 1]], ["c1", "山下達郎", 5, [], "Tatsuro Yamashita"]],
  artists: { a1a1: [[1, 100], [0, 40]] },
};

test("a file is fetched once, and again only after failing", async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    return asked.length === 1
      ? new Response("oops", { status: 503 })
      : new Response(JSON.stringify(small));
  });
  await assert.rejects(shelved("/similar", "a1a1"));
  const [list, nobody] = await Promise.all([shelved("/similar", "a1a1"), shelved("/similar/", "a1a2")]);
  assert.deepEqual(list, [
    { id: "c1", name: "山下達郎", score: 100, listeners: 5, styles: [], latin: "Tatsuro Yamashita" },
    { id: "b1", name: "Air", score: 40, listeners: 9, styles: ["downtempo", "electro"] },
  ]);
  assert.equal(nobody, null);
  assert.deepEqual(asked, ["/similar/a1.json", "/similar/a1.json"]);
  await shelved("/similar", "b1b1");
  assert.equal(asked.at(-1), "/similar/b1.json");
});

test("an id that is none is nowhere, and costs no request", async (t) => {
  const fetched = t.mock.method(globalThis, "fetch", async () => new Response("{}"));
  assert.equal(await shelved("/similar", ""), null);
  assert.equal(await shelved("/similar", "../x"), null);
  assert.equal(fetched.mock.callCount(), 0);
});

test("the shipped files hold together", () => {
  const genres: GenreFile = read("genres");
  const opens = new Map<string, boolean>();
  let sized = 0;
  let styled = 0;
  let all = 0;
  for (const [shard, { styles, names, artists }] of shelves) {
    assert.equal(new Set(styles).size, styles.length, `${shard}: a style repeats`);
    for (const style of styles) {
      if (!opens.has(style)) opens.set(style, findGenre(genres, style)?.name === style);
      assert.ok(opens.get(style), `${style} can't be opened`);
    }
    for (const [, name, listeners, mine, latin] of names) {
      all++;
      if (listeners > 0) sized++;
      if (mine.length) styled++;
      assert.ok(Number.isInteger(listeners) && listeners >= 0, name);
      assert.ok(mine.length <= 3 && mine.every((s) => styles[s]), name);
      if (latin !== undefined) {
        assert.match(latin, /\p{Script=Latin}/u);
        assert.doesNotMatch(name, /\p{Script=Latin}/u);
      }
    }
    assert.equal(new Set(names.map(([id]) => id)).size, names.length, `${shard}: a name repeats`);
    assert.ok(names.every(([id, name]) => /^[0-9a-f-]{36}$/.test(id) && name));
    const used = new Set<number>();
    for (const [id, list] of Object.entries(artists)) {
      assert.equal(shardOf(id), shard);
      assert.ok(list.length > 0 && list.length <= 25, id);
      assert.equal(list[0][1], 100, id);
      assert.equal(new Set(list.map(([i]) => i)).size, list.length, id);
      list.forEach(([i, score], n) => {
        used.add(i);
        assert.ok(names[i] && names[i][0] !== id, id);
        assert.ok(Number.isInteger(score) && score >= 5, id);
        assert.ok(!n || score <= list[n - 1][1], `${id} is out of order`);
      });
    }
    assert.equal(used.size, names.length, `${shard}: a name is shipped for nothing`);
  }
  assert.ok(sized / all > 0.98 && styled / all > 0.9, `${sized}, ${styled} of ${all}`);
});

test("nearly everybody in the genre files is there", () => {
  const share = (file: GenreFile | MoreFile) =>
    file.artists.filter(([id]) => shelves.get(shardOf(id))!.artists[id]).length /
    file.artists.length;
  assert.ok(share(read("genres")) > 0.95);
  assert.ok(share(read("genres-more")) > 0.8);
});
