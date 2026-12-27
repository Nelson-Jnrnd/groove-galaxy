/**
 * Who sounds like whom, for the artists of the genre files, ready to be read.
 *
 * ListenBrainz can take a quarter of a minute to say it, which is too long
 * for a visitor's second click. scripts/build-similar.ts asks beforehand and
 * spreads the answers over many small files, by how the id begins: whoever
 * is travelled to next is in any of them, so each has to be quick to fetch.
 */
export interface Shelf {
  /** The styles in this file, which are all names of genres. */
  styles: string[];
  /** Every artist anybody in this file is similar to. */
  names: ShelvedName[];
  /** By artist id: [index into `names`, percent of the closest], closest first. */
  artists: Record<string, [number, number][]>;
}

export type ShelvedName = [
  id: string,
  name: string,
  listeners: number,
  /** Indexes into the file's `styles`. */
  styles: number[],
  /** Only for a name with no Latin letters in it. */
  latin?: string,
];

export interface ShelvedNeighbour {
  id: string;
  name: string;
  /** From 5 to 100, where the closest is 100. */
  score: number;
  /** 0 when nobody knows. */
  listeners: number;
  /** Up to three genres, the leading one first. */
  styles: string[];
  /** The name in Latin letters, to show with one that has none. Never to look up. */
  latin?: string;
}

/**
 * Two digits make 256 files of some twenty kilobytes. With one digit it was
 * sixteen of three hundred, nearly all of it about somebody else.
 */
const DIGITS = 2;

export const SHARDS = Array.from({ length: 16 ** DIGITS }, (_, i) =>
  i.toString(16).padStart(DIGITS, "0"),
);

/** Which file an artist is in. */
export const shardOf = (id: string) => id.slice(0, DIGITS).toLowerCase();

const loading = new Map<string, Promise<Shelf>>();

/** A file is fetched once. A failed attempt can be tried again. */
function load(url: string): Promise<Shelf> {
  let shelf = loading.get(url);
  if (!shelf) {
    shelf = read(url).catch((err: unknown) => {
      loading.delete(url);
      throw err;
    });
    loading.set(url, shelf);
  }
  return shelf;
}

async function read(url: string): Promise<Shelf> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Shelf;
}

/**
 * An artist's neighbours, closest first, or null for an artist who isn't
 * there and has to be asked about. `baseUrl` is the folder with the files.
 */
export async function shelved(
  baseUrl: string,
  id: string,
): Promise<ShelvedNeighbour[] | null> {
  const shard = shardOf(id);
  if (!SHARDS.includes(shard)) return null;
  const { names, styles, artists } = await load(`${baseUrl.replace(/\/$/, "")}/${shard}.json`);
  if (!Object.hasOwn(artists, id)) return null;
  return artists[id].map(([i, score]) => {
    const [near, name, listeners, mine, latin] = names[i];
    return {
      id: near,
      name,
      score,
      listeners,
      styles: mine.map((s) => styles[s]),
      ...(latin ? { latin } : {}),
    };
  });
}
