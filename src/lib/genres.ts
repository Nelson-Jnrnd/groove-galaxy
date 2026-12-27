/**
 * Genres to start exploring from, for a visitor with no history to import.
 *
 * public/genres.json holds the best-known ones with their artists, and the
 * name of every other genre MusicBrainz has, which are looked up when picked.
 * scripts/build-genres.ts makes it, ranking artists with the same function
 * the page uses, so that both kinds of genre read alike.
 */
import { norm } from "./names.ts";

export interface GenreFile {
  /** Says which genres-more.json goes with it, see there. */
  made: string;
  /** Every genre MusicBrainz knows, in its spelling, and French rap. */
  names: string[];
  /** Styles that aren't genres: where artists are from. Numbered on from `names`. */
  places: string[];
  artists: PackedArtist[];
  genres: {
    /** Index into `names`. */
    name: number;
    /** The heading it is shown under. */
    family: string;
    /** Indexes into `names`, closest first. */
    related: number[];
    /** [index into `artists`, strength from 0 to 1], best first. */
    artists: [number, number][];
  }[];
}

/**
 * public/genres-more.json: the artists of the next few hundred genres, those
 * people see most as a style on the map. It is only fetched when one of them
 * is opened, and leans on the first file for everything it can.
 */
export interface MoreFile {
  /** The same as in the first file, or the numbers below mean other things. */
  made: string;
  /** Numbered on from the first file's artists. */
  artists: PackedArtist[];
  genres: {
    /** Index into the first file's `names`. */
    name: number;
    /** [index into both files' artists, strength], best first. */
    artists: [number, number][];
  }[];
}

/** The cover is "release/image" at the Cover Art Archive, or empty. */
export type PackedArtist = [
  id: string,
  name: string,
  listeners: number,
  styles: number[],
  cover: string,
  /** Only for a name with no Latin letters in it. */
  latin?: string,
];

export interface Genre {
  name: string;
  /** Empty for a genre whose artists have to be looked up. */
  family: string;
  curated: boolean;
  /** Empty when it isn't curated. */
  related: string[];
}

export interface GenreArtist {
  id: string;
  name: string;
  /** How far people agree that this artist is this genre, from 0 to 1. */
  match: number;
  listeners: number;
  tags: string[];
  cover: string;
  /** The name in Latin letters, to show with one that has none. Never to look up. */
  latin?: string;
}

/* ─── loading ────────────────────────────────────────────────────────── */

/** Reads a file once. A failed attempt can be tried again. */
function once<T>(): (url: string) => Promise<T> {
  let loading: Promise<T> | null = null;
  return (url) => {
    loading ??= read<T>(url).catch((err: unknown) => {
      loading = null;
      throw err;
    });
    return loading;
  };
}

async function read<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** The genres, fetched once. A failed attempt can be tried again. */
export const loadGenres = once<GenreFile>();
const loadMore = once<MoreFile>();

/* ─── finding a genre by name ────────────────────────────────────────── */

/** What people call a genre that MusicBrainz calls something else. */
const ALIASES: Record<string, string[]> = {
  "hip hop": ["rap"],
  "french rap": ["rap français", "french hip hop"],
  "contemporary r&b": ["r&b", "rnb"],
  "drum and bass": ["dnb", "d&b"],
  electronic: ["electronic music", "électronique", "musique électronique"],
  "synth-pop": ["electro pop"],
  classical: ["classical music", "classique", "musique classique"],
  "modern classical": ["neo-classical", "néo-classique"],
  "chanson française": ["chanson", "french chanson", "variété française", "french pop"],
  "french house": ["french touch"],
  "k-pop": ["korean pop"],
  "city pop": ["japanese city pop"],
  "psychedelic rock": ["psych rock", "rock psychédélique"],
  "progressive rock": ["prog rock", "rock progressif"],
  "alternative rock": ["alt rock", "rock alternatif"],
  "heavy metal": ["hard metal"],
};

/** The words of a genre's name, with every way of writing "and" the same. */
const wordsOf = (name: string) =>
  norm(name)
    .replace(/&/g, " n ")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => (word === "and" ? "n" : word));

/** A real genre name that nobody should come upon unasked. */
export const UNSUITABLE = new Set(["pigfuck", "shitgaze"]);

/** The first of an artist's styles that is a genre one could go to. */
export function leadingGenre(file: GenreFile, styles: string[], besides = ""): string | undefined {
  for (const style of styles) {
    const genre = findGenre(file, style)?.name;
    if (genre && genre !== besides) return genre;
  }
  return undefined;
}

interface Entry {
  genre: Genre;
  /** Its name and aliases, as words. */
  spellings: string[][];
}

const indexes = new WeakMap<GenreFile, Entry[]>();

/** Every genre, curated ones first, ready to be compared with a query. */
function indexOf(file: GenreFile): Entry[] {
  let index = indexes.get(file);
  if (!index) {
    const curated = file.genres.map((g) => ({
      name: file.names[g.name],
      family: g.family,
      curated: true,
      related: g.related.map((i) => file.names[i]),
    }));
    const taken = new Set(curated.map((g) => g.name));
    const rest = file.names
      .filter((name) => !taken.has(name) && !UNSUITABLE.has(name))
      .map((name) => ({ name, family: "", curated: false, related: [] }));
    index = [...curated, ...rest].map((genre) => ({
      genre,
      spellings: [genre.name, ...(ALIASES[genre.name] ?? [])].map(wordsOf),
    }));
    indexes.set(file, index);
  }
  return index;
}

/**
 * How well a spelling answers a query: 0 is the very name, 1 starts with it,
 * 2 has a later word that does, 3 doesn't. Spaces are ignored, so "hiphop",
 * "hip-hop" and "hip hop" are one query.
 */
function distance(spelling: string[], query: string): number {
  if (spelling.join("") === query) return 0;
  for (let i = 0; i < spelling.length; i++) {
    if (spelling.slice(i).join("").startsWith(query)) return i ? 2 : 1;
  }
  return 3;
}

/** An alias that is only begun comes after the names that begin that way. */
const nearest = (spellings: string[][], query: string) =>
  Math.min(...spellings.map((s, i) => {
    const far = distance(s, query);
    return i && far ? far + 0.5 : far;
  }));

/** Genres for a half-typed name: closest first, and curated before the rest. */
export function searchGenres(file: GenreFile, query: string, limit = 8): Genre[] {
  const wanted = wordsOf(query).join("");
  if (!wanted) return [];
  return indexOf(file)
    .map(({ genre, spellings }) => ({ genre, far: nearest(spellings, wanted) }))
    .filter((m) => m.far < 3)
    .sort(
      (a, b) =>
        a.far - b.far ||
        Number(b.genre.curated) - Number(a.genre.curated) ||
        // The shorter name is the broader genre.
        a.genre.name.length - b.genre.name.length ||
        a.genre.name.localeCompare(b.genre.name),
    )
    .slice(0, limit)
    .map((m) => m.genre);
}

/** The genre a name stands for, however it is written, or null. */
export function findGenre(file: GenreFile, name: string): Genre | null {
  const index = indexOf(file);
  const wanted = wordsOf(name).join("");
  if (!wanted) return null;
  const lower = name.trim().toLowerCase();
  return (
    // A genre's own name is never another one's alias.
    index.find((e) => e.genre.name === lower) ??
    index.find((e) => e.spellings[0].join("") === wanted) ??
    index.find((e) => e.spellings.some((s) => s.join("") === wanted))
  )?.genre ?? null;
}

/* ─── who plays it ───────────────────────────────────────────────────── */

const COVERS = "https://coverartarchive.org/release";

function unpack(
  file: GenreFile,
  artists: PackedArtist[],
  [i, match]: [number, number],
): GenreArtist {
  const [id, name, listeners, styles, cover, latin] = artists[i];
  return {
    id,
    name,
    match,
    listeners,
    tags: styles.map((s) => file.names[s] ?? file.places[s - file.names.length]),
    cover: cover && `${COVERS}/${cover}-250.jpg`,
    ...(latin ? { latin } : {}),
  };
}

/** Every artist of the first file, best known first. */
export const allArtists = (file: GenreFile): GenreArtist[] =>
  file.artists
    .map((_, i) => unpack(file, file.artists, [i, 1]))
    .sort((a, b) => b.listeners - a.listeners);

/** The artists of a curated genre, best first. Empty for any other. */
export function genreArtists(file: GenreFile, name: string): GenreArtist[] {
  const found = findGenre(file, name)?.name;
  const genre = file.genres.find((g) => file.names[g.name] === found);
  return genre?.artists.map((a) => unpack(file, file.artists, a)) ?? [];
}

/**
 * The artists of any genre that ships with the page, best first, or null for
 * one that has to be looked up. Rejects when the second file can't be had.
 */
export async function artistsOf(
  file: GenreFile,
  name: string,
  moreUrl: string,
): Promise<GenreArtist[] | null> {
  const found = findGenre(file, name);
  if (!found) return null;
  if (found.curated) return genreArtists(file, found.name);
  const more = await loadMore(moreUrl);
  // One of the two is from before an update, and the other from after it.
  if (more.made !== file.made) return null;
  const genre = more.genres.find((g) => file.names[g.name] === found.name);
  if (!genre) return null;
  const artists = [...file.artists, ...more.artists];
  return genre.artists.map((a) => unpack(file, artists, a));
}

/* ─── a name that was nearly right ───────────────────────────────────── */

export type NearMiss =
  | { kind: "genre"; genre: Genre }
  | { kind: "artist"; artist: GenreArtist };

/** Shorter than this, everything is close to everything. */
const LEAST_LETTERS = 4;
/** Letters that may still be to come at the end of a query. */
const TO_COME = 2;

/**
 * How many letters are wrong, missing, too many, or swapped with the next
 * one, or Infinity for more than `most`. The last letters of the name may be
 * missing for free.
 */
function edits(query: string, name: string, most: number): number {
  const longest = query.length + most + TO_COME;
  if (name.length > longest || name.length < query.length - most) return Infinity;
  let before: number[] = [];
  let last = Array.from({ length: name.length + 1 }, (_, i) => i);
  for (let i = 1; i <= query.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= name.length; j++) {
      const same = query[i - 1] === name[j - 1];
      let cost = Math.min(last[j - 1] + (same ? 0 : 1), last[j] + 1, row[j - 1] + 1);
      if (i > 1 && j > 1 && query[i - 1] === name[j - 2] && query[i - 2] === name[j - 1]) {
        cost = Math.min(cost, before[j - 2] + 1);
      }
      row.push(cost);
      if (cost < least) least = cost;
    }
    // Even a swap reaches back only one row further.
    if (least > most + 1) return Infinity;
    before = last;
    last = row;
  }
  const best = Math.min(...last.slice(-1 - TO_COME));
  return best <= most ? best : Infinity;
}

/** Everything a typo could have meant, in the order it is offered. */
interface Target {
  /** The whole name first, then from each later word on, without spaces. */
  spellings: string[];
  /** Curated genres, then artists, then the other genres. */
  rank: number;
  found: () => NearMiss;
}

const targets = new WeakMap<GenreFile, Target[]>();

function targetsOf(file: GenreFile): Target[] {
  let list = targets.get(file);
  if (!list) {
    const tails = (words: string[]) => words.map((_, i) => words.slice(i).join(""));
    const genres = indexOf(file).map(({ genre, spellings }) => ({
      spellings: spellings.map((s) => s.join("")),
      rank: genre.curated ? 0 : 2,
      found: (): NearMiss => ({ kind: "genre", genre }),
    }));
    const artists = file.artists
      .map(([, name, listeners, , , latin], i) => ({
        listeners,
        spellings: [name, latin ?? ""].flatMap((n) => tails(wordsOf(n))),
        rank: 1,
        found: (): NearMiss => ({ kind: "artist", artist: unpack(file, file.artists, [i, 1]) }),
      }))
      .sort((a, b) => b.listeners - a.listeners);
    list = [...genres, ...artists].sort((a, b) => a.rank - b.rank);
    targets.set(file, list);
  }
  return list;
}

/**
 * What a misspelt query probably meant: fewest wrong letters first, and then
 * curated genres, artists by how well they are known, and other genres.
 */
export function nearMisses(file: GenreFile, query: string, limit = 4): NearMiss[] {
  const wanted = wordsOf(query).join("");
  if (wanted.length < LEAST_LETTERS) return [];
  const most = wanted.length <= 5 ? 1 : 2;
  const close: { far: number; target: Target }[] = [];
  for (const target of targetsOf(file)) {
    let far = Infinity;
    for (const spelling of target.spellings) far = Math.min(far, edits(wanted, spelling, most));
    if (far <= most) close.push({ far, target });
  }
  // Sorting keeps the order of the targets among those equally far.
  return close
    .sort((a, b) => a.far - b.far)
    .slice(0, limit)
    .map((m) => m.target.found());
}

/* ─── ranking ────────────────────────────────────────────────────────── */

/** An artist as MusicBrainz's search describes them. */
export interface TaggedArtist {
  id: string;
  name: string;
  tags?: { name: string; count: number }[];
}

export interface RankedArtist {
  id: string;
  name: string;
  match: number;
  listeners: number;
}

/** "Various Artists" and "[unknown]" are not somebody to listen to. */
const NOBODY = /^(various artists|\[.*\])$/i;

/** What each rival genre takes off, see below. */
const RIVAL = 0.1;

/**
 * How far people agree on a genre for an artist: its votes next to those of
 * the artist's top genre. One vote out of one says less than ten out of ten.
 * And some artists have one vote for each of a dozen genres, which says
 * nothing about any, so genres with as many votes as this one count against it.
 */
function strength(artist: TaggedArtist, genre: string, known: ReadonlySet<string>): number {
  const tags = (artist.tags ?? []).map((t) => ({ ...t, name: t.name.toLowerCase() }));
  const votes = tags.find((t) => t.name === genre)?.count ?? 0;
  if (votes <= 0) return 0;
  // "british" or "seen live" having more votes takes nothing from a genre.
  const others = tags.filter((t) => t.name !== genre && known.has(t.name));
  const top = Math.max(votes, ...others.map((t) => t.count));
  const rivals = others.filter((t) => t.count >= votes).length;
  return ((votes / top) * (votes / (votes + 1))) / (1 + RIVAL * rivals);
}

/**
 * The artists that best stand for a genre: known by many, and for this.
 * `listeners` is by artist id, and `known` is every genre there is, which is
 * what `names` in the file holds.
 */
export function rankGenreArtists(
  rows: TaggedArtist[],
  listeners: ReadonlyMap<string, number>,
  genre: string,
  known: ReadonlySet<string>,
): RankedArtist[] {
  const wanted = genre.toLowerCase();
  const ranked = new Map<string, RankedArtist>();
  for (const row of rows) {
    if (!row.id || !row.name || NOBODY.test(row.name)) continue;
    const match = strength(row, wanted, known);
    if (match) {
      const { id, name } = row;
      ranked.set(id, { id, name, match, listeners: listeners.get(id) ?? 0 });
    }
  }
  const worth = (a: RankedArtist) => a.listeners * a.match ** 1.5;
  // The map goes by name, so of two namesakes only the better one can stay.
  const names = new Set<string>();
  return [...ranked.values()]
    .sort((a, b) => worth(b) - worth(a) || b.match - a.match)
    .filter((a) => !names.has(norm(a.name)) && names.add(norm(a.name)));
}
