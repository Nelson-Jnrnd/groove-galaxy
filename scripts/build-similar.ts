/**
 * Makes public/similar/<00-ff>.json: who sounds like each of the artists in
 * the genre files, so that travelling from one to the next needn't wait for
 * ListenBrainz, which can take a quarter of a minute over it.
 *
 *   node --experimental-strip-types scripts/build-similar.ts [minutes]
 *
 * Run it after build-genres.ts. An artist without an answer in the time given
 * is left out, and the page asks about them itself. Answers are kept, so
 * running it again carries on where it stopped.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { GenreFile, MoreFile } from "../src/lib/genres.ts";
import { SHARDS, shardOf, type Shelf } from "../src/lib/shelf.ts";
import { similarTo } from "./ask.ts";

const minutes = Number(process.argv[2] ?? 45);
const AT_ONCE = 6;
const TRIES = 6;

const NEIGHBOURS = 30;
/** In percent of the closest neighbour. */
const LEAST = 5;

/** The same as in src/lib/artists.ts: they turn up next to everybody. */
const NOBODY = new Set([
  "89ad4ac3-39f7-470e-963a-56509c546377",
  "125ec42a-7229-4250-afc5-e057484327fe",
]);

const read = (name: string) =>
  JSON.parse(readFileSync(new URL(`../public/${name}.json`, import.meta.url), "utf8"));
const first: GenreFile = read("genres");
const more: MoreFile = read("genres-more");
// Those a visitor meets first come first, in case time runs out.
const ids = [
  ...first.artists,
  ...more.artists.sort((a, b) => b[2] - a[2]),
].map(([id]) => id);

/* ─── asking ─────────────────────────────────────────────────────────── */

interface Neighbour {
  id: string;
  name: string;
  score: number;
}

const found = new Map<string, Neighbour[]>();
let empty = 0;
let failed = 0;
const start = Date.now();
const queue = [...ids];

async function work() {
  while (queue.length && Date.now() - start < minutes * 60000) {
    const id = queue.shift()!;
    const answer = await similarTo(id, TRIES).catch(() => null);
    if (!Array.isArray(answer)) {
      failed++;
      continue;
    }
    const list = answer
      .map((r) => ({
        id: String(r.artist_mbid ?? ""),
        name: String(r.name ?? "").trim(),
        score: Number(r.score),
      }))
      .filter((n) => n.id && n.name && n.score > 0 && n.id !== id && !NOBODY.has(n.id))
      .sort((a, b) => b.score - a.score)
      // Now and then an answer lists somebody twice.
      .filter((n, i, all) => all.findIndex((m) => m.id === n.id) === i);
    if (list.length) found.set(id, list);
    else empty++;
    const done = found.size + empty + failed;
    if (done % 200 === 0) {
      console.log(`${done} of ${ids.length}, ${Math.round((Date.now() - start) / 1000)} s, ${failed} failed`);
    }
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, work));

/* ─── the files ──────────────────────────────────────────────────────── */

const folder = new URL("../public/similar/", import.meta.url);
// Whole again each time, so that no file outlives the way they are named.
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
let largest = 0;
let total = 0;
for (const shard of SHARDS) {
  const at = new Map<string, number>();
  const file: Shelf = { names: [], artists: {} };
  for (const id of ids) {
    const list = found.get(id);
    if (shardOf(id) !== shard || !list) continue;
    file.artists[id] = list
      .slice(0, NEIGHBOURS)
      .map((n): [Neighbour, number] => [n, Math.round((n.score / list[0].score) * 100)])
      .filter(([, percent]) => percent >= LEAST)
      .map(([n, percent]) => {
        if (!at.has(n.id)) at.set(n.id, file.names.push([n.id, n.name]) - 1);
        return [at.get(n.id)!, percent];
      });
  }
  const json = JSON.stringify(file);
  writeFileSync(new URL(`${shard}.json`, folder), json);
  const size = Buffer.byteLength(json);
  largest = Math.max(largest, size);
  total += size;
}
const known = first.artists.filter(([id]) => found.has(id)).length;
console.log(
  `${found.size} of ${ids.length} artists (${known} of the first ${first.artists.length}),`,
  `${empty} have no neighbours, ${failed} failed, ${queue.length} not asked,`,
  `${Math.round((Date.now() - start) / 1000)} s; ${total} bytes, largest ${largest}`,
);
