/**
 * A small persistent cache for what was looked up about artists.
 *
 * The point of it is one observation: **similarity is not personal.** That
 * Daft Punk is close to Justice is true of everybody's map, so those entries
 * are worth keeping for a long time and are equally useful to whoever's
 * listening history is being drawn next. The same goes for an artist's tags
 * and their cover art. The listening itself is not in here; it has a
 * database of its own (see library.ts).
 *
 * Entries are filed by kind, each kind with its own lifetime, in IndexedDB — localStorage is synchronous (it would jank the map mid-layout)
 * and caps out around 5 MB, which a few hundred artists can approach.
 *
 * Everything degrades quietly: private-browsing modes, disabled storage and
 * eviction all end up at "no cached value", which is a cache miss and
 * nothing worse.
 */

const DB_NAME = "groove-galaxy";
/** Bump to invalidate every cached entry after a shape change. */
const DB_VERSION = 2;
const STORE = "lookups";

/** How long each kind of entry stays trustworthy. */
export const TTL = {
  /** Which artist a name means. */
  who: 30 * 24 * 3600e3,
  /** The same, going by nothing but the name. */
  guess: 30 * 24 * 3600e3,
  /** Who sounds like whom barely moves, and is the expensive thing to fetch. */
  similar: 30 * 24 * 3600e3,
  /** Tags drift slowly and only decide a group's name. */
  tags: 30 * 24 * 3600e3,
  /** Global listener counts move slowly; only exploration's node size needs them. */
  listeners: 30 * 24 * 3600e3,
  /** An artist's cover art changes about as often as their discography. */
  art: 30 * 24 * 3600e3,
  /** Which artists a genre has, for the genres that don't ship with the page. */
  genre: 30 * 24 * 3600e3,
} as const;

export type Kind = keyof typeof TTL;

/**
 * "Nothing found" is worth remembering, but not for a month: an artist with
 * no tags or cover today may have some next week, and an empty answer is
 * also what a bad moment at the other end looks like. A day is enough to spare a
 * reload from asking again.
 */
const EMPTY_TTL = 24 * 3600e3;
const SHORT_WHEN_EMPTY = new Set<Kind>(["who", "guess", "similar", "tags", "art", "listeners", "genre"]);

const isEmpty = (value: unknown) =>
  value === "" ||
  value === 0 ||
  (Array.isArray(value) && value.length === 0) ||
  (value as { id?: string } | null)?.id === "";

/** Whether an entry can still be trusted. Pure, so the policy is testable. */
export function isFresh(
  entry: Pick<Entry<unknown>, "kind" | "value" | "storedAt">,
  now = Date.now(),
): boolean {
  const full = TTL[entry.kind] ?? 0;
  const ttl =
    SHORT_WHEN_EMPTY.has(entry.kind) && isEmpty(entry.value)
      ? Math.min(full, EMPTY_TTL)
      : full;
  return now - entry.storedAt <= ttl;
}

export interface Entry<T> {
  key: string;
  kind: Kind;
  value: T;
  storedAt: number;
  /** Last read, for eviction — the useful entries are the re-read ones. */
  usedAt: number;
  /** Roughly how much room this takes, measured when it was written. */
  bytes?: number;
}

/**
 * What a cached entry is worth keeping, highest first. Eviction spends what
 * only enriches a map before what the map is built on.
 */
const KEEP: Record<Kind, number> = {
  /** Enrichment: a map is perfectly usable without it. */
  art: 0,
  listeners: 0,
  tags: 1,
  /** A hundred come with one request. */
  who: 2,
  guess: 1,
  genre: 1,
  /** One request each, and the same answer for every library. */
  similar: 3,
};

const MAX_ENTRIES = 8000;
const MAX_BYTES = 40 * 1024 * 1024;
/** What to assume for entries written before sizes were recorded. */
const ASSUMED_BYTES = 2048;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null); // storage disabled entirely
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      // A version bump means the shape changed, so start clean rather than
      // trying to migrate cached third-party payloads.
      for (const name of db.objectStoreNames) db.deleteObjectStore(name);
      const store = db.createObjectStore(STORE, { keyPath: "key" });
      store.createIndex("usedAt", "usedAt");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function idb<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T | null> {
  return open().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) return resolve(null);
        let request: IDBRequest;
        try {
          request = run(db.transaction(STORE, mode).objectStore(STORE));
        } catch {
          return resolve(null);
        }
        request.onsuccess = () => resolve(request.result as T);
        request.onerror = () => resolve(null);
      }),
  );
}

const keyOf = (kind: Kind, id: string) =>
  `${kind}:${id.toLowerCase().normalize("NFKD")}`;

/** Counters, so the page can be honest about where its data came from. */
export const stats = { hits: 0, misses: 0, writes: 0 };

export async function get<T>(kind: Kind, id: string): Promise<T | null> {
  const key = keyOf(kind, id);
  const asked = generation;
  const entry = await idb<Entry<T>>("readonly", (s) => s.get(key));
  if (!entry || !isFresh(entry)) {
    stats.misses++;
    return null;
  }
  stats.hits++;
  // Touch in the background; a stale usedAt only costs eviction accuracy.
  if (asked === generation) void idb("readwrite", (s) => s.put({ ...entry, usedAt: Date.now() }));
  return entry.value;
}

export async function set<T>(kind: Kind, id: string, value: T): Promise<void> {
  stats.writes++;
  const now = Date.now();
  await idb("readwrite", (s) =>
    s.put({
      key: keyOf(kind, id),
      kind,
      value,
      storedAt: now,
      usedAt: now,
      bytes: sizeOf(value),
    }),
  );
}

let generation = 0;
/**
 * Which life of the cache this is. An answer asked for in an earlier one,
 * before it was cleared, shouldn't be put back into it.
 */
export const era = () => generation;

/** Drop everything. Which artists were looked up says what was listened to. */
export async function clear(): Promise<void> {
  generation++;
  await idb("readwrite", (s) => s.clear());
}

/**
 * A rough byte count for the eviction budget. Stringifying is cheap next to
 * the request that produced the value, and being wrong by a factor of two
 * here only shifts when housekeeping runs.
 */
function sizeOf(value: unknown): number {
  try {
    return JSON.stringify(value).length;
  } catch {
    return ASSUMED_BYTES;
  }
}

/**
 * Which entries to drop to get back inside both budgets: cheapest kind
 * first, and within a kind the least recently used. Pure, so the policy can
 * be tested without a browser.
 */
export function evictionOrder(
  entries: Entry<unknown>[],
  { maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES } = {},
): string[] {
  let count = entries.length;
  let bytes = entries.reduce((s, e) => s + (e.bytes ?? ASSUMED_BYTES), 0);
  if (count <= maxEntries && bytes <= maxBytes) return [];

  const order = [...entries].sort(
    (a, b) => KEEP[a.kind] - KEEP[b.kind] || a.usedAt - b.usedAt,
  );
  const doomed: string[] = [];
  for (const e of order) {
    if (count <= maxEntries && bytes <= maxBytes) break;
    doomed.push(e.key);
    count--;
    bytes -= e.bytes ?? ASSUMED_BYTES;
  }
  return doomed;
}

/**
 * Drop expired entries, then the least recently used ones if the store is
 * still over budget. Called once per load, after the map is interactive —
 * it is housekeeping, never something a visitor waits for.
 */
export async function sweep(): Promise<void> {
  const db = await open();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const store = db.transaction(STORE, "readwrite").objectStore(STORE);
    const all = store.getAll();
    all.onerror = () => resolve();
    all.onsuccess = () => {
      const entries = (all.result || []) as Entry<unknown>[];
      const now = Date.now();
      const live: Entry<unknown>[] = [];
      for (const e of entries) {
        if (!isFresh(e, now)) store.delete(e.key);
        else live.push(e);
      }
      for (const key of evictionOrder(live)) store.delete(key);
      resolve();
    };
  });
}

/** For the method note: how much of this map came out of the cache. */
export function summary(): string {
  const total = stats.hits + stats.misses;
  // Nothing to say on a first visit; "0 of 301" is noise, not information.
  if (!total || !stats.hits) return "";
  return stats.hits === total
    ? "served entirely from this browser's cache"
    : `${stats.hits} of ${total} lookups came from this browser's cache`;
}
