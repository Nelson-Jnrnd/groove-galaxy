/**
 * Makes public/genres.json: the genres a visitor without a history can start
 * from, and who plays them. And public/genres-more.json, which has the artists
 * of the genres they are likely to come across from there.
 *
 *   node --experimental-strip-types scripts/build-genres.ts
 *
 * Which genres, and under which heading, is chosen below. The artists are
 * not: they come from the votes of MusicBrainz's users and from how many
 * people play them on ListenBrainz, through the ranking the page itself uses.
 *
 * MusicBrainz answers once a second and often not at all, so every answer is
 * kept, see ask.ts. A second run only asks what is missing.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { albumCover, stylesIn } from "../src/lib/artists.ts";
import {
  rankGenreArtists,
  type GenreFile,
  type MoreFile,
  type PackedArtist,
  type RankedArtist,
  type TaggedArtist,
} from "../src/lib/genres.ts";
import type { ExampleFile } from "../src/lib/example.ts";
import { norm } from "../src/lib/names.ts";
import { ask, similarTo } from "./ask.ts";

/** The genres by family, in the order they are offered. */
const FAMILIES: Record<string, string[]> = {
  Rock: [
    "rock", "alternative rock", "indie rock", "psychedelic rock",
    "progressive rock", "punk", "post-punk", "grunge", "shoegaze", "post-rock",
  ],
  Pop: ["pop", "indie pop", "synth-pop", "dream pop", "k-pop", "city pop"],
  "Hip hop": ["hip hop", "trap", "french rap"],
  Electronic: [
    "electronic", "house", "french house", "techno", "ambient", "trip hop",
    "drum and bass", "dubstep", "synthwave",
  ],
  "Soul & funk": ["soul", "contemporary r&b", "funk", "disco"],
  Jazz: ["jazz", "jazz fusion"],
  Metal: ["heavy metal", "black metal", "death metal", "metalcore"],
  "Folk & country": ["folk", "indie folk", "country", "blues"],
  Chanson: ["chanson française"],
  Reggae: ["reggae", "dub"],
  Classical: ["classical", "modern classical"],
  Latin: ["bossa nova", "salsa", "reggaeton"],
  African: ["afrobeat", "afrobeats"],
};

/**
 * People split some genres over several tags: the Ramones have 24 votes for
 * "punk rock" and 6 for "punk". Whichever has the most speaks for them.
 */
const SAME: Record<string, string[]> = {
  punk: ["punk rock"],
  "chanson française": ["chanson", "french chanson", "chanson francaise"],
  "french rap": ["hip hop", "rap", "rap français", "rap fr", "french hip hop"],
};

/**
 * MusicBrainz has no genre for French rap, which is one of the largest
 * scenes there is. It is hip hop by somebody French, or called French, who
 * raps: the producers of instrumental hip hop are far better known abroad.
 */
const FRENCH_RAP = "french rap";
const FRENCH = /^(french|français|rap fr|rap français|french (rap|hip[ -]hop))$/;
const PRODUCER = /^(instrumental|abstract hip hop|downtempo|trip hop|house|electro)|^electronic/;

/** The most that keeps the file under 250 kB. */
const ARTISTS = 30;
/** Below this an artist is mostly something else, however famous. */
const TRUE_ENOUGH = 0.2;
const RELATED = 6;

/** The second file: how many genres, and how many artists in each. */
const MORE_GENRES = 300;
/** The most that keeps the second file under 450 kB. */
const MORE_ARTISTS = 18;
/** With fewer artists than this a genre is better looked up. */
const MORE_LEAST = 8;
/** The styles of an artist that get shown. */
const LEADING = 3;
/** Pages of a hundred artists to read per genre. The pool below finds the rest. */
const PAGES = 1;
/** Fewer listeners than this and there is little to explore from. */
const HEARD = 200;

type Json = Record<string, any>;

const MUSICBRAINZ = "https://musicbrainz.org/ws/2";
const LISTENBRAINZ = "https://api.listenbrainz.org/1";

const inParts = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );

/* ─── every genre there is ───────────────────────────────────────────── */

const names: string[] = [];
for (let count = 1; names.length < count; ) {
  const page = await ask(`${MUSICBRAINZ}/genre/all?fmt=json&limit=100&offset=${names.length}`);
  count = page["genre-count"];
  names.push(...page.genres.map((g: Json) => g.name));
}
const known = new Set(names);
const curated = Object.entries(FAMILIES).flatMap(([family, list]) =>
  list.map((name) => ({ name, family })),
);
for (const { name } of curated) {
  if (name !== FRENCH_RAP && !known.has(name)) throw new Error(`Not a genre: ${name}`);
}
names.push(FRENCH_RAP);

/* ─── who might be in them ───────────────────────────────────────────── */

/**
 * A search finds the artists with a genre, but in no useful order: of the
 * thirty thousand tagged "hip hop" the first pages needn't hold anybody
 * famous. So the artists people play most are considered for every genre too,
 * and so is whoever is played next to the best of what was found.
 */
const pool = new Set<string>();
for (const { name } of curated) {
  // Two tags say who is meant; a search has no way to ask for the area.
  const query = name === FRENCH_RAP ? `tag:"hip hop" AND country:FR` : `tag:"${name}"`;
  for (let page = 0; page < PAGES; page++) {
    const found = await ask(
      `${MUSICBRAINZ}/artist?query=${encodeURIComponent(query)}&fmt=json&limit=100&offset=${page * 100}`,
    );
    for (const a of found.artists) pool.add(a.id);
    if (found.artists.length < 100) break;
  }
  console.log(`searched ${name}: ${pool.size} artists so far`);
}
for (const range of ["year", "this_year", "half_yearly", "month"]) {
  const top = await ask(
    `${LISTENBRAINZ}/stats/sitewide/artists?range=${range}&count=1000`,
  );
  for (const a of top.payload.artists) if (a.artist_mbid) pool.add(a.artist_mbid);
}
const example: ExampleFile = JSON.parse(
  readFileSync(new URL("../public/example.json", import.meta.url), "utf8"),
);
for (const [id] of example.names) pool.add(id);

/** What ListenBrainz has on artists: votes, area, listeners. */
const about = new Map<string, Json>();
const listeners = new Map<string, number>();

async function lookUp(ids: string[]) {
  const fresh = ids.filter((id) => !listeners.has(id));
  for (const part of inParts(fresh, 1000)) {
    for (const r of await ask(`${LISTENBRAINZ}/popularity/artist`, { artist_mbids: part })) {
      listeners.set(r.artist_mbid, r.total_user_count ?? 0);
    }
  }
  const heard = fresh.filter((id) => (listeners.get(id) ?? 0) >= HEARD);
  for (const part of inParts(heard, 50)) {
    const found = await ask(
      `${LISTENBRAINZ}/metadata/artist/?inc=tag&artist_mbids=${part.join(",")}`,
    );
    for (const a of found) about.set(a.artist_mbid, a);
  }
  console.log(`${about.size} artists known`);
}

const textOf = (tag: unknown) => String(tag).trim().toLowerCase();
const votesOf = (a: Json): Json[] => a.tag?.artist ?? [];

function ranking(genre: string): RankedArtist[] {
  const same = new Set([genre, ...(SAME[genre] ?? [])]);
  const rows: TaggedArtist[] = [];
  for (const a of about.values()) {
    const tags = votesOf(a)
      .map((t) => ({ name: textOf(t.tag), count: Number(t.count) }))
      .filter((t) => t.count > 0);
    const has = (what: RegExp) => tags.some((t) => what.test(t.name));
    if (genre === FRENCH_RAP) {
      if (a.area !== "France" && !has(FRENCH)) continue;
      if (has(PRODUCER)) continue;
    }
    const votes = Math.max(0, ...tags.filter((t) => same.has(t.name)).map((t) => t.count));
    rows.push({
      id: a.artist_mbid,
      name: a.name,
      tags: [...tags.filter((t) => !same.has(t.name)), { name: genre, count: votes }],
    });
  }
  return rankGenreArtists(rows, listeners, genre, known);
}

await lookUp([...pool]);
const near = new Set<string>();
for (const { name } of curated) {
  for (const { id } of ranking(name).slice(0, 12)) {
    const found = await similarTo(id);
    for (const n of found) near.add(n.artist_mbid);
  }
}
await lookUp([...near]);

// The page goes by name, so a name can only mean one artist in the whole
// file: the one a search for it would lead to.
const holders = new Map<string, string>();
for (const [id, { name }] of about) {
  const holder = holders.get(norm(name));
  if (!holder || listeners.get(id)! > listeners.get(holder)!) holders.set(norm(name), id);
}
for (const [id, { name }] of about) {
  if (holders.get(norm(name)) !== id) about.delete(id);
}

/* ─── the file ───────────────────────────────────────────────────────── */

const styles = new Map([...about].map(([id, a]) => [id, stylesIn(votesOf(a))]));
const best = (genre: string, most: number) =>
  ranking(genre)
    .filter((a) => a.match >= TRUE_ENOUGH && styles.get(a.id)!.length)
    .slice(0, most);
const chosen = curated.map((g) => ({ ...g, artists: best(g.name, ARTISTS) }));

/** Every other genre, the ones most often shown as somebody's style first. */
const shown = new Map<string, number>();
for (const list of styles.values()) {
  for (const s of list.slice(0, LEADING)) {
    if (known.has(s) && !curated.some((g) => g.name === s)) shown.set(s, (shown.get(s) ?? 0) + 1);
  }
}
const further = [...shown]
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  .map(([name]) => ({ name, artists: best(name, MORE_ARTISTS) }))
  .filter((g) => g.artists.length >= MORE_LEAST)
  .slice(0, MORE_GENRES);

/** How many of the artists looked at have a style at all. */
const common = new Map<string, number>();
for (const list of styles.values()) {
  for (const s of list) common.set(s, (common.get(s) ?? 0) + 1);
}

/** The genres either file has artists for: following a link needs no lookup. */
const shipped = new Set([...chosen, ...further].map((g) => g.name));

/** The styles a genre's artists share, and share more than others do. */
function relatedTo(genre: string, artists: RankedArtist[]): string[] {
  const shared = new Map<string, number>();
  for (const { id } of artists) {
    for (const s of styles.get(id)!) {
      if (s !== genre && shipped.has(s)) shared.set(s, (shared.get(s) ?? 0) + 1);
    }
  }
  const worth = ([s, n]: [string, number]) =>
    (n / artists.length) * Math.log(1 + (n / artists.length) / (common.get(s)! / styles.size));
  // One artist's oddity is not what a genre has in common.
  return [...shared]
    .filter(([, n]) => n >= 3)
    .sort((a, b) => worth(b) - worth(a))
    .slice(0, RELATED)
    .map(([s]) => s);
}

const ids = [...new Set(chosen.flatMap((g) => g.artists.map((a) => a.id)))];
const first = new Set(ids);
const moreIds = [...new Set(further.flatMap((g) => g.artists.map((a) => a.id)))].filter(
  (id) => !first.has(id),
);
const covers = new Map<string, string>();
// Apart, so that a change to the second list doesn't ask for the first again.
for (const part of [...inParts(ids, 8), ...inParts(moreIds, 8)]) {
  const found = await ask(
    `${LISTENBRAINZ}/metadata/artist/?inc=release_group&artist_mbids=${part.join(",")}`,
  );
  for (const a of found) {
    // Every cover's address is the same but for the release and the image.
    const [, cover = ""] = /release\/(.+)-250\.jpg$/.exec(albumCover(a.release_group ?? [])) ?? [];
    covers.set(a.artist_mbid, cover);
  }
}

const number = new Map(names.map((name, i) => [name, i]));
const places: string[] = [];
const numberOf = (style: string) => {
  if (!number.has(style)) {
    number.set(style, names.length + places.length);
    places.push(style);
  }
  return number.get(style)!;
};
const at = new Map([...ids, ...moreIds].map((id, i) => [id, i]));
const pack = (id: string): PackedArtist => [
  id,
  about.get(id)!.name,
  listeners.get(id)!,
  styles.get(id)!.map(numberOf),
  covers.get(id) ?? "",
];
const refer = (a: RankedArtist): [number, number] => [at.get(a.id)!, Number(a.match.toFixed(2))];

const file: GenreFile = {
  made: "",
  names,
  places,
  artists: ids.map(pack),
  genres: chosen.map(({ name, family, artists }) => ({
    name: number.get(name)!,
    family,
    related: relatedTo(name, artists).map(numberOf),
    artists: artists.map(refer),
  })),
};
const more: MoreFile = {
  made: "",
  artists: moreIds.map(pack),
  genres: further.map(({ name, artists }) => ({
    name: number.get(name)!,
    artists: artists.map(refer),
  })),
};
// The second counts on from the first, so they only work as a pair.
file.made = more.made = createHash("sha1")
  .update(JSON.stringify([file, more]))
  .digest("hex")
  .slice(0, 8);
for (const [name, content] of Object.entries({ genres: file, "genres-more": more })) {
  const json = JSON.stringify(content);
  writeFileSync(new URL(`../public/${name}.json`, import.meta.url), json);
  const bare = content.artists.filter((a) => !a[4]).length;
  console.log(
    `${name}: ${content.genres.length} genres, ${content.artists.length} artists,`,
    `${bare} without a cover, ${Buffer.byteLength(json)} bytes`,
  );
}

for (const { name, artists } of [...chosen, ...further]) {
  console.log(`\n${name} (${artists.length}) ~ ${relatedTo(name, artists).join(", ")}`);
  console.log("  " + artists.slice(0, 12).map((a) => `${a.name} ${a.match.toFixed(2)}`).join(", "));
}
