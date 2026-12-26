/**
 * A listening history, held in the browser.
 *
 * Every play is two numbers: when it ended and which track it was. Kept as
 * columns rather than as objects, because fifteen years of listening is a
 * few hundred thousand of them and all of it is read on every map.
 */
import { norm } from "./names.ts";
import type { Period } from "./period.ts";

export interface Library {
  artists: string[];
  /** Track titles, and which artist (by index) each one belongs to. */
  tracks: string[];
  trackArtist: Uint32Array;
  /** When each play ended, unix seconds, oldest first… */
  at: Uint32Array;
  /** …and what it was, as an index into `tracks`. */
  track: Uint32Array;
}

/** Which history the page is drawing: the visitor's own, or the example. */
export type LibraryId = "mine" | "example";

export interface TopArtist {
  name: string;
  plays: number;
  /** Their most played tracks, which is how the artist is told apart from others of that name. */
  tracks: string[];
}

export interface Play {
  at: number;
  artist: string;
  track: string;
}

/** Collects plays in any order and packs them into a library. */
export class LibraryBuilder {
  private readonly artists: string[] = [];
  private readonly artistIds = new Map<string, number>();
  private readonly trackIds = new Map<string, number>();
  private readonly tracks: string[] = [];
  private readonly owners: number[] = [];
  private readonly at: number[] = [];
  private readonly track: number[] = [];

  add({ at, artist, track }: Play) {
    // Artists change how they write their name: Charli XCX, Charli xcx.
    let a = this.artistIds.get(norm(artist));
    if (a === undefined) {
      this.artistIds.set(norm(artist), (a = this.artists.length));
      this.artists.push(artist);
    }
    const key = `${a}\n${track}`;
    let t = this.trackIds.get(key);
    if (t === undefined) {
      this.trackIds.set(key, (t = this.tracks.length));
      this.tracks.push(track);
      this.owners.push(a);
    }
    this.at.push(at);
    this.track.push(t);
  }

  build(): Library {
    const order = Uint32Array.from(this.at.keys()).sort(
      (i, j) => this.at[i] - this.at[j],
    );
    return {
      artists: this.artists,
      tracks: this.tracks,
      trackArtist: Uint32Array.from(this.owners),
      at: Uint32Array.from(order, (i) => this.at[i]),
      track: Uint32Array.from(order, (i) => this.track[i]),
    };
  }
}

export const firstPlay = (lib: Library) => lib.at[0] ?? 0;
export const lastPlay = (lib: Library) => lib.at[lib.at.length - 1] ?? 0;

const DAYS: Partial<Record<Period, number>> = { "7day": 7 };
const MONTHS: Partial<Record<Period, number>> = {
  "1month": 1,
  "3month": 3,
  "6month": 6,
  "12month": 12,
};

/**
 * Where a period starts, in unix seconds.
 *
 * Counted back from the last play in the file rather than from today: a file
 * takes weeks to arrive and is then kept for months, and "the last 7 days"
 * would otherwise be empty by the time anybody looked.
 */
export function periodStart(lib: Library, period: Period): number {
  const end = lastPlay(lib);
  const days = DAYS[period];
  if (days) return end - days * 24 * 3600;
  const months = MONTHS[period];
  if (!months) return 0;
  const date = new Date(end * 1000);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - months);
  // 31 March minus a month is the last day of February, not 3 March.
  const longest = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  ).getUTCDate();
  date.setUTCDate(Math.min(day, longest));
  return Math.floor(date.getTime() / 1000);
}

/** How many of an artist's tracks are worth trying to recognise them by. */
const TRACKS_PER_ARTIST = 5;

/** The most played artists of a period, and how many there were in all. */
export function topArtists(
  lib: Library,
  period: Period,
): { artists: TopArtist[]; total: number } {
  const from = periodStart(lib, period);
  const plays = new Uint32Array(lib.artists.length);
  for (let i = lib.at.length - 1; i >= 0 && lib.at[i] > from; i--) {
    plays[lib.trackArtist[lib.track[i]]]++;
  }
  const ids = [...plays.keys()].filter((a) => plays[a] > 0);
  ids.sort((a, b) => plays[b] - plays[a] || a - b);
  const tracks = topTracks(lib);
  return {
    total: ids.length,
    artists: ids.map((a) => ({
      name: lib.artists[a],
      plays: plays[a],
      tracks: tracks(a),
    })),
  };
}

/**
 * Each artist's most played tracks, over the whole history whatever the
 * period: they are only used to recognise the artist, and that shouldn't
 * depend on what was played this week.
 */
export function topTracks(lib: Library): (artist: number) => string[] {
  let best = trackCache.get(lib);
  if (!best) {
    const count = new Uint32Array(lib.tracks.length);
    for (const t of lib.track) count[t]++;
    best = lib.artists.map(() => []);
    for (const t of [...count.keys()].sort((a, b) => count[b] - count[a])) {
      const mine = best[lib.trackArtist[t]];
      if (mine.length < TRACKS_PER_ARTIST) mine.push(lib.tracks[t]);
    }
    trackCache.set(lib, best);
  }
  return (artist) => best[artist];
}
const trackCache = new WeakMap<Library, string[][]>();

/** A longer silence than this ends a sitting. */
const SITTING_S = 30 * 60;
/** How many plays back still counts as "next to". */
const REACH = 5;
/** Fewer times next to each other than this is chance. */
const LEAST_TOGETHER = 3;

/**
 * Who the listener plays next to whom: for each of the given artists, the
 * others by how often they turn up within a few plays of each other, on a
 * scale of 0 to 1. Taken relative to how much both are played, or everybody
 * would be closest to the favourite.
 */
export function playedTogether(
  lib: Library,
  names: string[],
): (artist: number) => { other: number; score: number }[] {
  const wanted = new Map(names.map((name, i) => [name, i]));
  const place = lib.artists.map((name) => wanted.get(name) ?? -1);
  const plays = new Uint32Array(names.length);
  const together = names.map(() => new Map<number, number>());
  let recent: number[] = [];
  for (let i = 0; i < lib.at.length; i++) {
    if (i && lib.at[i] - lib.at[i - 1] > SITTING_S) recent = [];
    const a = place[lib.trackArtist[lib.track[i]]];
    if (a >= 0) {
      plays[a]++;
      for (const b of new Set(recent)) {
        if (b < 0 || b === a) continue;
        together[a].set(b, (together[a].get(b) || 0) + 1);
        together[b].set(a, (together[b].get(a) || 0) + 1);
      }
    }
    recent.push(a);
    if (recent.length > REACH) recent.shift();
  }
  return (a) =>
    [...together[a]]
      .filter(([, times]) => times >= LEAST_TOGETHER)
      .map(([other, times]) => ({
        other,
        score: Math.min(1, times / Math.sqrt(plays[a] * plays[other])),
      }))
      .sort((x, y) => y.score - x.score || x.other - y.other);
}

/* ─── keeping it ─────────────────────────────────────────────────────── */

/*
 * A database of its own, not a corner of the lookup cache: that one is
 * emptied whenever its shape changes, and this is the one thing here that
 * can't be fetched again.
 */
const DB_NAME = "groove-galaxy-library";
const STORE = "library";
const KEY = "mine";

function transact<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(DB_NAME, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      // Only once the transaction is through is the write really kept.
      tx.oncomplete = () => {
        db.close();
        resolve(request.result);
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

/** The visitor's own history, or null when there is none in this browser. */
export async function loadMine(): Promise<Library | null> {
  try {
    return ((await transact("readonly", (s) => s.get(KEY))) as Library) ?? null;
  } catch {
    return null; // storage is off, so nothing can have been kept
  }
}

/** Whether it could be kept. Without storage it lasts as long as the page. */
export async function saveMine(lib: Library): Promise<boolean> {
  try {
    await transact("readwrite", (s) => s.put(lib, KEY));
    // Ask the browser not to clear it when the disk gets full.
    void navigator.storage?.persist?.().catch(() => false);
    return true;
  } catch {
    return false;
  }
}

export async function deleteMine(): Promise<void> {
  await transact("readwrite", (s) => s.delete(KEY));
}
