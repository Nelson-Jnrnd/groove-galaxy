/**
 * Exploring from a genre: finding it however it is typed, ranking who plays
 * it, and the file that ships with the page.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  artistsOf,
  findGenre,
  genreArtists,
  loadGenres,
  nearMisses,
  rankGenreArtists,
  searchGenres,
  type GenreFile,
  type MoreFile,
} from "../src/lib/genres.ts";
import { norm } from "../src/lib/names.ts";

const file: GenreFile = JSON.parse(
  readFileSync(new URL("../public/genres.json", import.meta.url), "utf8"),
);
const more: MoreFile = JSON.parse(
  readFileSync(new URL("../public/genres-more.json", import.meta.url), "utf8"),
);
const names = (query: string, limit?: number) =>
  searchGenres(file, query, limit).map((g) => g.name);

test("a genre is found however it is written", () => {
  for (const [query, name] of [
    ["hip hop", "hip hop"],
    ["hiphop", "hip hop"],
    ["Hip-Hop", "hip hop"],
    ["rap", "hip hop"],
    ["drum n bass", "drum and bass"],
    ["Drum & Bass", "drum and bass"],
    ["dnb", "drum and bass"],
    ["rnb", "contemporary r&b"],
    ["R&B", "contemporary r&b"],
    ["kpop", "k-pop"],
    ["synthpop", "synth-pop"],
    ["Électronique", "electronic"],
    ["chanson", "chanson française"],
    ["CHANSON FRANCAISE", "chanson française"],
    ["rap francais", "french rap"],
    ["french touch", "french house"],
  ]) {
    assert.equal(names(query)[0], name, query);
  }
});

test("half a name is enough, and genres with artists come first", () => {
  assert.equal(names("drum n b")[0], "drum and bass");
  assert.equal(names("shoeg")[0], "shoegaze");
  // Electro is a genre of its own, but many mean electronic music by it.
  assert.deepEqual(names("electro").slice(0, 2), ["electro", "electronic"]);
  const house = searchGenres(file, "house", 50);
  assert.equal(house[0].name, "house");
  assert.ok(house.some((g) => g.name === "deep house"), "a later word counts");
});

test("a search is short, and empty when there is nothing to say", () => {
  assert.equal(names("a").length, 8);
  assert.equal(names("rock", 3).length, 3);
  for (const query of ["", "  ", "-", "qzxw"]) {
    assert.deepEqual(names(query), [], query);
  }
});

test("a name leads to one genre, or none", () => {
  assert.deepEqual(findGenre(file, "Trip-Hop")?.name, "trip hop");
  assert.equal(findGenre(file, "trip hop")?.curated, true);
  assert.equal(findGenre(file, "trip"), null);
  assert.equal(findGenre(file, ""), null);
  const small = findGenre(file, "vaporwave")!;
  assert.deepEqual(small, { name: "vaporwave", family: "", curated: false, related: [] });
  assert.deepEqual(genreArtists(file, "vaporwave"), []);
  // One name is a slur of a genre, and is kept out of labels and search.
  const kept = file.names.filter((name) => findGenre(file, name)?.name === name);
  assert.deepEqual(file.names.filter((name) => !kept.includes(name)), ["pigfuck", "shitgaze"]);
});

const artist = (id: string, votes: Record<string, number>, name = id) => ({
  id, name, tags: Object.entries(votes).map(([name, count]) => ({ name, count })),
});
const known = new Set(["trip hop", "pop", "rock"]);
const heard = (list: Record<string, number>) => new Map(Object.entries(list));

test("the known artists of a genre come before stars who brush it", () => {
  const ranked = rankGenreArtists(
    [
      artist("Madonna", { pop: 33, "trip hop": 1 }),
      artist("Portishead", { "trip hop": 20, rock: 2 }),
      artist("Bedroom", { "trip hop": 5 }),
    ],
    heard({ Madonna: 300000, Portishead: 150000, Bedroom: 40 }),
    "Trip Hop",
    known,
  );
  assert.deepEqual(ranked.map((a) => a.name), ["Portishead", "Madonna", "Bedroom"]);
  assert.ok(ranked[0].match > 0.9 && ranked[1].match < 0.05);
});

test("one vote says less than many, and jokes take nothing away", () => {
  const match = (votes: Record<string, number>) =>
    rankGenreArtists([artist("a", votes)], heard({ a: 1 }), "trip hop", known)[0]?.match;
  assert.ok(match({ "trip hop": 1 }) < match({ "trip hop": 9 }));
  assert.equal(match({ "trip hop": 9, british: 40 }), match({ "trip hop": 9 }));
  assert.equal(match({ "trip hop": 0, pop: 3 }), undefined);
  assert.equal(match({ "trip hop": -2 }), undefined);
  assert.equal(match({}), undefined);
});

test("nobody is listed twice, and nobody who isn't somebody", () => {
  const ranked = rankGenreArtists(
    [
      artist("1", { rock: 5 }, "Nirvana"),
      artist("2", { rock: 5 }, "Nirvana"),
      artist("2", { rock: 5 }, "Nirvana"),
      artist("3", { rock: 5 }, "Various Artists"),
      artist("4", { rock: 5 }, "[unknown]"),
      { id: "5", name: "Untagged" },
    ],
    heard({ 1: 10, 2: 9000, 3: 99999, 4: 99999 }),
    "rock",
    known,
  );
  assert.deepEqual(ranked.map((a) => a.id), ["2"]);
});

test("the shipped genres hold together", () => {
  const unique = (list: unknown[], what: string) =>
    assert.equal(new Set(list).size, list.length, `${what} repeats`);
  const styles = file.names.length + file.places.length;
  unique([...file.names, ...file.places], "a style");
  unique(file.artists.map((a) => a[0]), "an artist");
  // The map knows artists by name, so namesakes would be taken for one another.
  unique(file.artists.map((a) => norm(a[1])), "a name");
  unique(file.genres.map((g) => g.name), "a genre");
  for (const [id, name, listeners, tags, cover] of file.artists) {
    assert.match(id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.ok(name && listeners > 0, name);
    assert.ok(tags.length && tags.every((t) => t >= 0 && t < styles), name);
    assert.match(cover, /^([0-9a-f-]{36}\/\d+)?$/);
  }
  const used = new Set<number>();
  for (const genre of file.genres) {
    const name = file.names[genre.name];
    assert.ok(name && genre.family);
    assert.ok(genre.artists.length >= 20, `${name}: ${genre.artists.length} artists`);
    unique(genre.artists.map(([i]) => i), `an artist of ${name}`);
    for (const [i, match] of genre.artists) {
      used.add(i);
      assert.ok(match > 0 && match <= 1, name);
    }
    assert.ok(genre.related.length >= 4 && genre.related.length <= 6, name);
    unique(genre.related, `a neighbour of ${name}`);
    assert.ok(genre.related.every((r) => file.names[r] && r !== genre.name), name);
  }
  assert.equal(used.size, file.artists.length, "no artist is shipped for nothing");
});

test("today's names stand beside the classics", () => {
  const top = (genre: string, n: number) =>
    genreArtists(file, genre).slice(0, n).map((a) => a.latin ?? a.name);
  const has = (genre: string, n: number, wanted: string[]) => {
    const list = top(genre, n);
    for (const name of wanted) assert.ok(list.includes(name), `${name} in ${genre}: ${list}`);
  };
  has("french rap", 30, ["IAM", "MC Solaar", "Booba", "Nekfeu", "PNL", "SCH", "Damso", "Jul", "Ninho"]);
  has("classical", 12, ["Johann Sebastian Bach", "Wolfgang Amadeus Mozart", "Ludwig van Beethoven"]);
  has("afrobeats", 15, ["Wizkid", "Burna Boy", "Asake", "Tems", "Rema", "Davido"]);
  has("city pop", 5, ["Tatsuro Yamashita", "Mariya Takeuchi"]);
  // Their label has to lead back to where they were found.
  for (const a of genreArtists(file, "french rap")) assert.equal(a.tags[0], "french rap", a.name);
});

test("a name in another script comes with one in Latin letters", () => {
  const artists = [...file.artists, ...more.artists];
  const other = artists.filter(([, name]) => /\p{L}/u.test(name) && !/\p{Script=Latin}/u.test(name));
  assert.ok(other.length > 50);
  assert.ok(other.filter((a) => a[5]).length / other.length > 0.95);
  for (const a of artists) {
    if (a[5]) assert.ok(other.includes(a) && /\p{Script=Latin}/u.test(a[5]), a[1]);
  }
});

test("a misspelt name is still understood", () => {
  const first = (query: string) => {
    const [miss] = nearMisses(file, query);
    return miss && (miss.kind === "genre" ? miss.genre.name : miss.artist.name);
  };
  for (const [query, name] of [
    ["clasical", "classical"],
    ["mile davi", "Miles Davis"],
    ["Astor Piazola", "Astor Piazzolla"],
    ["Gojirra", "Gojira"],
    ["tehcno", "techno"],
    ["bethoven", "Ludwig van Beethoven"],
    ["shoegase", "shoegaze"],
    ["portished", "Portishead"],
  ]) {
    assert.equal(first(query), name, query);
  }
  for (const query of ["", "abc", "qzxwvkj", "the quick brown fox"]) {
    assert.deepEqual(nearMisses(file, query), [], query);
  }
  assert.ok(nearMisses(file, "metla").length <= 4);
  assert.equal(nearMisses(file, "rocc", 1).length, 1);
});

test("the second file goes with the first", () => {
  assert.ok(file.made);
  assert.equal(more.made, file.made);
  const styles = file.names.length + file.places.length;
  const all = [...file.artists, ...more.artists];
  assert.equal(new Set(all.map((a) => a[0])).size, all.length, "an artist repeats");
  assert.equal(new Set(all.map((a) => norm(a[1]))).size, all.length, "a name repeats");
  for (const [, name, listeners, tags, cover] of more.artists) {
    assert.ok(name && listeners > 0, name);
    assert.ok(tags.length && tags.every((t) => t >= 0 && t < styles), name);
    assert.match(cover, /^([0-9a-f-]{36}\/\d+)?$/);
  }
  const genres = [...file.genres, ...more.genres].map((g) => g.name);
  assert.equal(new Set(genres).size, genres.length, "a genre is in both, or twice");
  for (const g of file.genres) {
    assert.ok(g.related.every((r) => genres.includes(r)), "a related genre has no artists");
  }
  const used = new Set<number>();
  for (const genre of more.genres) {
    const name = file.names[genre.name];
    assert.ok(name);
    assert.ok(genre.artists.length >= 8, `${name}: ${genre.artists.length} artists`);
    assert.equal(new Set(genre.artists.map(([i]) => i)).size, genre.artists.length, name);
    for (const [i, match] of genre.artists) {
      used.add(i);
      assert.ok(all[i] && match >= 0.2 && match <= 1, name);
    }
  }
  assert.ok(more.artists.every((_, i) => used.has(file.artists.length + i)));
});

test("a genre's artists come out whole, best first", () => {
  const list = genreArtists(file, "Trip-Hop");
  assert.ok(list.slice(0, 10).some((a) => a.name === "Portishead"));
  const worth = list.map((a) => a.listeners * a.match ** 1.5);
  // The file rounds the match, so neighbours may differ by a hair.
  assert.ok(worth.every((w, i) => !i || w <= worth[i - 1] * 1.05));
  const one = list.find((a) => a.name === "Portishead")!;
  assert.ok(one.tags.includes("trip hop"));
  assert.match(one.cover, /^https:\/\/coverartarchive\.org\/release\/.+\/\d+-250\.jpg$/);
  assert.ok(file.genres.every((g) =>
    genreArtists(file, file.names[g.name]).every((a) => a.tags.every(Boolean))));
});

test("the file is fetched once, and again only after failing", async (t) => {
  let asked = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++asked === 1 ? new Response("oops", { status: 503 }) : new Response(JSON.stringify(file)));
  await assert.rejects(loadGenres("/genres.json"));
  const [a, b] = await Promise.all([loadGenres("/genres.json"), loadGenres("/genres.json")]);
  assert.equal(a, b);
  assert.equal(asked, 2);
});

test("a genre outside the first file is found in the second, or is to be looked up", async (t) => {
  const asked: string[] = [];
  let reply = () => new Response("oops", { status: 503 });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    return reply();
  });
  const of = (name: string) => artistsOf(file, name, "/genres-more.json");
  assert.deepEqual(await of("Trip-Hop"), genreArtists(file, "trip hop"));
  assert.equal(await of("no such genre"), null);
  assert.deepEqual(asked, [], "neither needs the second file");

  await assert.rejects(of("vaporwave"));
  reply = () => new Response(JSON.stringify(more));
  const [punk, again] = await Promise.all([of("Punk Rock"), of("punk rock")]);
  assert.equal(asked.length, 2, "asked again after failing, and then only once");
  assert.deepEqual(punk, again);
  assert.ok(punk!.slice(0, 8).some((a) => a.name === "Ramones"));
  assert.ok(punk!.every((a) => a.id && a.tags.length && a.tags.every(Boolean)));

  const covered = new Set(more.genres.map((g) => g.name));
  const missing = file.names.find((n, i) => !covered.has(i) && !findGenre(file, n)!.curated)!;
  assert.equal(await of(missing), null);
  // The numbers in one file mean nothing next to another edition of the other.
  assert.equal(await artistsOf({ ...file, made: "earlier" }, "punk rock", ""), null);
});
