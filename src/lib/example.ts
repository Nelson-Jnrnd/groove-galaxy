/**
 * The invented listener shown to somebody who hasn't imported anything yet.
 *
 * public/example.json says how often each artist was played in each year.
 * The plays themselves are dealt out here, the same way every time.
 */
import type { Seed } from "./artists.ts";
import { LibraryBuilder, type Library } from "./library.ts";

export interface ExampleFile {
  /** Every artist anybody is similar to, as [id, name]. */
  names: [string, string][];
  artists: {
    name: string;
    id: string;
    track: string;
    tags: string[];
    cover: string;
    /** [index into `names`, score] */
    similar: [number, number][];
    /** Plays per year, from FIRST_YEAR on. */
    years: number[];
  }[];
}

const FIRST_YEAR = 2019;
const LAST_DAY = Date.UTC(2026, 10, 30, 12);

/** A small, repeatable source of randomness (mulberry32). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deal the plays out over the calendar, in phases the way people listen. */
export function exampleLibrary(file: ExampleFile): Library {
  const next = random(20190101);
  const library = new LibraryBuilder();
  for (const { name, track, years } of file.artists) {
    years.forEach((plays, i) => {
      const start = Date.UTC(FIRST_YEAR + i, 0, 1) / 1000;
      const end = Math.min(Date.UTC(FIRST_YEAR + i + 1, 0, 1), LAST_DAY) / 1000;
      const length = end - start;
      const peak = next();
      for (let n = 0; n < plays; n++) {
        // Half of the plays gather around one phase of the year.
        const when =
          n % 2 ? next() : (peak + (next() + next() - 1) * 0.12 + 1) % 1;
        library.add({ at: Math.floor(start + when * length), artist: name, track });
      }
    });
  }
  return library.build();
}

export interface Example {
  library: Library;
  /** What is known about its artists, for artists.ts. */
  seeds: Seed[];
}

let loading: Promise<Example> | null = null;

/** The example, fetched once. A failed attempt can be tried again. */
export function loadExample(url: string): Promise<Example> {
  loading ??= fetchExample(url).catch((err: unknown) => {
    loading = null;
    throw err;
  });
  return loading;
}

async function fetchExample(url: string): Promise<Example> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const file = (await res.json()) as ExampleFile;
  return {
    library: exampleLibrary(file),
    seeds: file.artists.map((a) => ({
      name: a.name,
      id: a.id,
      tags: a.tags,
      cover: a.cover,
      similar: a.similar.map(([n, score]) => ({
        id: file.names[n][0],
        name: file.names[n][1],
        score,
      })),
    })),
  };
}
