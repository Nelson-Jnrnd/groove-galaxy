/**
 * What the world knows about an artist: who sounds like them, their styles,
 * how widely they are heard, and a cover to show.
 *
 * It all comes from ListenBrainz and MusicBrainz, which are open and ask for
 * no key and no account. They know artists by id rather than by name, so a
 * name is turned into an id first, and the rest of the site never sees one.
 *
 * Every read goes through the cache first, and requests run through one
 * shared pool so that the background work (styles, covers) can never starve
 * the thing the map is waiting on.
 */
import * as cache from "./cache.ts";
import { norm } from "./names.ts";

const LABS = "https://labs.api.listenbrainz.org";
const LISTENBRAINZ = "https://api.listenbrainz.org/1";
const MUSICBRAINZ = "https://musicbrainz.org/ws/2";
const COVERS = "https://coverartarchive.org/release";

/** The only session-based model ListenBrainz currently serves for artists. */
const ALGORITHM =
  "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30";

/** More at once gets a map no sooner; the answers just take longer. */
const CONCURRENCY = 8;

export interface SimilarArtist {
  name: string;
  match: number;
}

/** An artist to look up: the tracks are what tells two namesakes apart. */
export interface Known {
  name: string;
  tracks: string[];
}

/* ─── request pool ───────────────────────────────────────────────────── */

/**
 * "urgent" is what a visitor is looking at right now, in Exploration Mode.
 * "normal" is the map's own build. "background" only enriches something that
 * is already usable.
 *
 * Without the top tier, opening Exploration Mode while a map was still being
 * built queued its one blocking request behind three hundred others.
 */
type Priority = "urgent" | "normal" | "background";
const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, normal: 1, background: 2 };
const pending: { job: () => Promise<void>; priority: Priority }[] = [];
let active = 0;

function schedule<T>(run: () => Promise<T>, priority: Priority): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    pending.push({ priority, job: () => run().then(resolve, reject) });
    pump();
  });
}

function pump() {
  while (active < CONCURRENCY && pending.length) {
    let index = 0;
    for (let i = 1; i < pending.length; i++) {
      if (PRIORITY_RANK[pending[i].priority] < PRIORITY_RANK[pending[index].priority]) {
        index = i;
      }
    }
    const { job } = pending.splice(index, 1)[0];
    active++;
    job().finally(() => {
      active--;
      pump();
    });
  }
}

/* ─── one request ────────────────────────────────────────────────────── */

export class LookupError extends Error {
  /** The HTTP status, or 0 for an answer that made no sense. */
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * How long one request may take. Without a limit, a connection that opens
 * and then says nothing holds its place in the pool for good.
 */
const TIMEOUT_MS = 20000;

/** How often one question is asked before giving up on it. */
const TRIES = 5;
/** …and when somebody is watching it happen. */
const URGENT_TRIES = 3;
/**
 * Attempts that have failed in a row, over all requests. ListenBrainz has
 * bad seconds, which are worth waiting out. After this many it is down, or
 * the connection is, and three hundred artists shouldn't each find that out
 * at their own pace.
 */
let misses = 0;
const DOWN = 32;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function once(url: string, body?: unknown): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: abort.signal,
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    // Read here, so that the time limit covers the body too.
    const text = await res.text();
    return new Response(text, { status: res.status, headers: res.headers });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask, and keep asking for a while when the answer is "not now". A failure
 * throws. It is never turned into an empty answer, because that would be
 * cached as one and outlive the bad moment by a month.
 */
async function ask(url: string, tries: number, body?: unknown): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await once(url, body);
    } catch (err) {
      // A dropped connection is usually over by the next try. A timeout has
      // already cost twenty seconds, so it only gets one more.
      const timedOut = err instanceof Error && err.name === "AbortError";
      if (++misses > DOWN || attempt + 1 >= (timedOut ? 2 : tries)) throw err;
      await sleep(500 * 2 ** attempt);
      continue;
    }
    if (res.status < 500) misses = 0;
    if (res.ok) {
      try {
        return await res.json();
      } catch {
        throw new LookupError("Malformed response", 0);
      }
    }
    // Being throttled is not a failure, it is a request to slow down, and
    // ListenBrainz says for how long.
    if (res.status === 429 && attempt < 5) {
      const wait = Number(res.headers.get("X-RateLimit-Reset-In")) || 2 ** attempt;
      await sleep(Math.min(wait, 12) * 1000 + 250);
      continue;
    }
    if (res.status >= 500 && ++misses <= DOWN && attempt + 1 < tries) {
      await sleep(500 * 2 ** attempt);
      continue;
    }
    throw new LookupError(`HTTP ${res.status}`, res.status);
  }
}

const call = (url: string, priority: Priority, body?: unknown) =>
  schedule(() => ask(url, priority === "urgent" ? URGENT_TRIES : TRIES, body), priority);

/** MusicBrainz allows one request a second, so these wait in line. */
let musicBrainzTurn: Promise<unknown> = Promise.resolve();
function callMusicBrainz(path: string): Promise<unknown> {
  const mine = musicBrainzTurn.then(() => call(`${MUSICBRAINZ}${path}`, "urgent"));
  musicBrainzTurn = mine.catch(() => {}).then(() => sleep(1000));
  return mine;
}

/* ─── many small questions, one request ──────────────────────────────── */

/** Long enough to gather a map's worth, too short to notice. */
const GATHER_MS = 30;

/**
 * ListenBrainz answers for many ids at once, while the page asks about one
 * artist at a time. This collects the questions and hands out the answers.
 * An id missing from the answer has nothing on file, which is `empty`.
 */
function gathered<T>(
  size: number,
  empty: T,
  fetchMany: (ids: string[], priority: Priority) => Promise<Map<string, T>>,
) {
  type Waiting = { id: string; resolve: (v: T) => void; reject: (e: unknown) => void };
  const waiting: Record<Priority, Waiting[]> = { urgent: [], normal: [], background: [] };

  function flush(priority: Priority) {
    const all = waiting[priority];
    waiting[priority] = [];
    for (let i = 0; i < all.length; i += size) {
      const part = all.slice(i, i + size);
      fetchMany([...new Set(part.map((w) => w.id))], priority).then(
        (found) => part.forEach((w) => w.resolve(found.get(w.id) ?? empty)),
        (err) => part.forEach((w) => w.reject(err)),
      );
    }
  }

  return (id: string, priority: Priority) =>
    new Promise<T>((resolve, reject) => {
      if (!waiting[priority].length) setTimeout(() => flush(priority), GATHER_MS);
      waiting[priority].push({ id, resolve, reject });
    });
}

/** Read through the cache, falling back to the network and keeping the result. */
async function cached<T>(
  kind: cache.Kind,
  id: string,
  fetcher: () => Promise<T>,
): Promise<T> {
  const era = cache.era();
  const hit = await cache.get<T>(kind, id);
  if (hit !== null) return hit;
  const value = await fetcher();
  if (era === cache.era()) void cache.set(kind, id, value);
  return value;
}

/** Forgiving reads of somebody else's JSON. */
type Json = Record<string, unknown>;
const rows = (raw: unknown): Json[] =>
  Array.isArray(raw) ? raw.filter((r): r is Json => !!r && typeof r === "object") : [];
const textOf = (raw: unknown) => (typeof raw === "string" ? raw.trim() : "");

/* ─── which artist a name means ──────────────────────────────────────── */

interface Identity {
  id: string;
  /** One of the visitor's own tracks, which leads to a cover they know. */
  recording: string;
}

/** What one library's names mean. Two libraries never share one. */
export interface Names {
  identities: Map<string, Identity>;
  own: Map<string, string>;
  seeded: Map<string, Seed>;
}

let { identities, own: ownNames, seeded } = namesFor();

/**
 * The listener's own name for an artist wins over the one on file. Spotify
 * says Kanye West where MusicBrainz says Ye, and to the map they have to be
 * the same artist. That is what `own` holds, by id. `seeds` are answers that
 * ship with the page, so that the example needs no network.
 */
export function namesFor(seeds: Seed[] = []): Names {
  const names: Names = { identities: new Map(), own: new Map(), seeded: new Map() };
  for (const artist of seeds) {
    names.seeded.set(artist.id, artist);
    names.identities.set(norm(artist.name), { id: artist.id, recording: "" });
    names.own.set(artist.id, artist.name);
  }
  return names;
}

/** Speak the names of another library from here on. */
export function use(names: Names) {
  ({ identities, own: ownNames, seeded } = names);
}

function remember(name: string, identity: Identity) {
  identities.set(norm(name), identity);
  if (!ownNames.has(identity.id)) ownNames.set(identity.id, name);
}

const LOOKUP_BATCH = 100;

/**
 * Work out who a library's artists are, from one of their tracks.
 *
 * A name alone isn't enough (there are a dozen Nirvanas), so the question is
 * "who recorded this track under this name". The best answer credits exactly
 * one artist, under exactly that name; anything less makes the artist's next
 * track worth a try. Artists nobody recognises stay on the map without ties.
 *
 * The answer is who couldn't be asked about, for want of a connection.
 */
export async function identify(list: Known[]): Promise<Set<string>> {
  const era = cache.era();
  const unknown: Known[] = [];
  await Promise.all(
    list.map(async (artist) => {
      if (identities.has(norm(artist.name))) return;
      const hit = await cache.get<Identity>("who", artist.name);
      if (!hit) unknown.push(artist);
      else if (hit.id) remember(artist.name, hit);
    }),
  );
  // The most played first, so that they get to keep a contested name.
  const order = new Map(list.map((a, i) => [a, i]));
  unknown.sort((a, b) => order.get(a)! - order.get(b)!);

  const best = new Map<Known, Identity & { sure: boolean }>();
  const unasked = new Set<Known>();
  for (let round = 0; round < 3; round++) {
    const open = unknown.filter((a) => a.tracks[round] && !best.get(a)?.sure);
    const batches: Known[][] = [];
    for (let i = 0; i < open.length; i += LOOKUP_BATCH) {
      batches.push(open.slice(i, i + LOOKUP_BATCH));
    }
    let answered = !batches.length;
    await Promise.all(
      batches.map(async (batch) => {
        const answer = await call(
          `${LABS}/acr-lookup/json`,
          "normal",
          batch.map((a) => ({
            artist_credit_name: a.name,
            recording_name: a.tracks[round],
          })),
        ).then((rows) => {
          answered = true;
          return rows;
        }, () => {
          for (const artist of batch) unasked.add(artist);
          return [];
        });
        for (const row of rows(answer)) {
          const artist = batch[Number(row.index)];
          const found = artist && readIdentity(artist.name, row);
          if (found && (found.sure || !best.has(artist))) best.set(artist, found);
        }
      }),
    );
    // Nobody there; asking about the next song won't change that.
    if (!answered) break;
  }
  const lost = new Set<string>();
  for (const artist of unknown) {
    const found = best.get(artist);
    if (found) remember(artist.name, found);
    // "Nobody by that name" is worth keeping too, but only if it was said.
    if (!found && unasked.has(artist)) lost.add(artist.name);
    else if (era === cache.era()) {
      void cache.set("who", artist.name, {
        id: found?.id ?? "",
        recording: found?.recording ?? "",
      });
    }
  }
  return lost;
}

function readIdentity(name: string, row: Json): (Identity & { sure: boolean }) | null {
  const ids = Array.isArray(row.artist_mbids) ? row.artist_mbids.map(String) : [];
  if (!ids.length) return null;
  const credited = norm(textOf(row.artist_credit_name));
  const wanted = norm(name);
  const sure = ids.length === 1 && credited === wanted;
  // "Kanye West" on "JAY-Z & Kanye West" is not the first name credited.
  if (ids.length > 1 && !credited.startsWith(wanted)) return null;
  return { id: ids[0], recording: textOf(row.recording_mbid), sure };
}

/** The id behind a name, searching for it only when somebody is waiting. */
async function idOf(name: string, urgent: boolean): Promise<string> {
  const known = identities.get(norm(name));
  if (known) return known.id;
  if (!urgent) return "";
  // Kept apart from "who": going by the name alone is a guess, and must not
  // decide who is meant in a library that has their songs.
  const found = await cached<Identity>("guess", name, async () => {
    const same = (await searchByName(name)).filter((m) => norm(m.name) === norm(name));
    return { id: same[0]?.id ?? "", recording: "" };
  });
  if (found.id) identities.set(norm(name), found);
  return found.id;
}

/* ─── the calls the map needs ────────────────────────────────────────── */

interface Neighbour {
  id: string;
  name: string;
  score: number;
}

/** "Various Artists" and "[unknown]" turn up next to everybody. */
const NOBODY = new Set([
  "89ad4ac3-39f7-470e-963a-56509c546377",
  "125ec42a-7229-4250-afc5-e057484327fe",
]);

/** Only the head is ever consulted. */
const NEIGHBOURS = 40;

/**
 * Artists that get played in the same sittings, closest first, on a scale
 * where the closest is 1.
 *
 * One request per artist. The service accepts several ids at once, but then
 * lists each neighbour under only one of them, which loses most of the map.
 */
export async function similar(
  name: string,
  { urgent = false }: { urgent?: boolean } = {},
): Promise<SimilarArtist[]> {
  const id = await idOf(name, urgent);
  if (!id) return [];
  const list = seeded.get(id)?.similar ?? (await neighbours(id, urgent));
  const top = list[0]?.score || 1;
  const near: SimilarArtist[] = [];
  for (const n of list) {
    const shown = ownNames.get(n.id) ?? n.name;
    const holder = identities.get(norm(shown));
    if (!holder) identities.set(norm(shown), { id: n.id, recording: "" });
    // Somebody else of the same name as an artist in the library. Everything
    // past here goes by name, and would take them for that artist.
    else if (holder.id !== n.id && ownNames.has(holder.id)) continue;
    near.push({ name: shown, match: n.score / top });
  }
  return near;
}

const neighbours = (id: string, urgent: boolean) =>
  cached<Neighbour[]>("similar", id, async () => {
    const answer = await call(
      `${LABS}/similar-artists/json`,
      urgent ? "urgent" : "normal",
      [{ artist_mbids: [id], algorithm: ALGORITHM }],
    );
    return rows(answer)
      .map((r) => ({
        id: textOf(r.artist_mbid),
        name: textOf(r.name),
        score: Number(r.score),
      }))
      .filter(
        (n) => n.id && n.name && n.score > 0 && n.id !== id && !NOBODY.has(n.id),
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, NEIGHBOURS);
  });

/** An artist's id and raw neighbours, for building the example. */
export async function describe(name: string) {
  const id = await idOf(name, false);
  return { id, neighbours: id ? await neighbours(id, false) : [] };
}

const readTags = gathered<string[]>(50, [], async (ids, priority) => {
  const answer = await call(
    `${LISTENBRAINZ}/metadata/artist/?inc=tag&artist_mbids=${ids.join(",")}`,
    priority,
  );
  return new Map(
    rows(answer).map((artist) => [
      textOf(artist.artist_mbid),
      stylesIn(rows((artist.tag as Json | undefined)?.artist)),
    ]),
  );
});

/**
 * Where music comes from can be what holds a group together, more than any
 * genre: French rap and French pop are played by the same people. Left out
 * are the places that would describe half of any map.
 */
const PLACES =
  /^(african|argentin(e|ian)|australian|austrian|belgian|brazilian|canadian|chilean|chinese|colombian|cuban|danish|dutch|finnish|french|german|greek|icelandic|indian|irish|israeli|italian|jamaican|japanese|korean|malian|mexican|nigerian|norwegian|polish|portuguese|quebec|russian|scottish|spanish|swedish|swiss|turkish|ukrainian|welsh)$/;

/**
 * The styles among an artist's tags, most agreed on first, and then where
 * they are from. People also tag decades and jokes; genres are marked.
 */
export function stylesIn(tags: Json[]): string[] {
  const agreed = tags
    .filter((t) => Number(t.count) > 0)
    .sort((a, b) => Number(b.count) - Number(a.count))
    .map((t) => ({ name: textOf(t.tag).toLowerCase(), genre: Boolean(t.genre_mbid) }));
  const genres = agreed.filter((t) => t.genre && t.name).slice(0, 7);
  const places = agreed.filter((t) => !t.genre && PLACES.test(t.name)).slice(0, 1);
  return [...genres, ...places].map((t) => t.name);
}

/** An artist's styles, used to name groups and to sort a System into slices. */
export async function tags(
  name: string,
  { urgent = false }: { urgent?: boolean } = {},
): Promise<string[]> {
  const id = await idOf(name, urgent);
  if (!id) return [];
  return (
    seeded.get(id)?.tags ??
    cached("tags", id, () => readTags(id, urgent ? "urgent" : "background"))
  );
}

const readListeners = gathered<number>(1000, 0, async (ids, priority) => {
  const answer = await call(`${LISTENBRAINZ}/popularity/artist`, priority, {
    artist_mbids: ids,
  });
  return new Map(
    rows(answer).map((r) => [textOf(r.artist_mbid), Number(r.total_user_count) || 0]),
  );
});

/** How many ListenBrainz users have ever played an artist. */
export async function listeners(
  name: string,
  { urgent = false }: { urgent?: boolean } = {},
): Promise<number> {
  const id = await idOf(name, urgent);
  if (!id) return 0;
  return cached("listeners", id, () =>
    readListeners(id, urgent ? "urgent" : "background"),
  );
}

const coverUrl = (release: unknown, image: unknown) =>
  release && image ? `${COVERS}/${String(release)}/${String(image)}-250.jpg` : "";

const readTrackCovers = gathered<string>(50, "", async (ids, priority) => {
  const answer = await call(
    `${LISTENBRAINZ}/metadata/recording/?inc=release&recording_mbids=${ids.join(",")}`,
    priority,
  );
  return new Map(
    Object.entries((answer ?? {}) as Record<string, Json>).map(([id, found]) => {
      const release = found?.release as Json | undefined;
      return [id, coverUrl(release?.caa_release_mbid, release?.caa_id)];
    }),
  );
});

/** A discography is a lot to read, so only a few artists at a time. */
const readAlbumCovers = gathered<string>(8, "", async (ids, priority) => {
  const answer = await call(
    `${LISTENBRAINZ}/metadata/artist/?inc=release_group&artist_mbids=${ids.join(",")}`,
    priority,
  );
  return new Map(
    rows(answer).map((artist) => [
      textOf(artist.artist_mbid),
      albumCover(rows(artist.release_group)),
    ]),
  );
});

/** The latest album of their own with a cover, or failing that any record. */
export function albumCover(records: Json[]): string {
  const own = records.filter((r) => r.caa_id && r.caa_release_mbid);
  const rank = (r: Json) =>
    (rows(r.artists).length === 1 ? 2 : 0) + (r.type === "Album" ? 1 : 0);
  own.sort(
    (a, b) => rank(b) - rank(a) || textOf(b.date).localeCompare(textOf(a.date)),
  );
  return own.length ? coverUrl(own[0].caa_release_mbid, own[0].caa_id) : "";
}

/**
 * A cover to stand for the artist: from the record the listener plays most,
 * and for an artist they don't play, from the latest album.
 */
export async function artwork(
  name: string,
  { urgent = false }: { urgent?: boolean } = {},
): Promise<string> {
  const id = await idOf(name, urgent);
  if (!id) return "";
  const own = seeded.get(id)?.cover;
  if (own) return own;
  const { recording } = identities.get(norm(name))!;
  const priority = urgent ? "urgent" : "background";
  return cached("art", id, async () => {
    const familiar = recording && (await readTrackCovers(recording, priority));
    return familiar || readAlbumCovers(id, priority);
  });
}

/* ─── searching ──────────────────────────────────────────────────────── */

/** Characters that mean something to MusicBrainz's search. */
const escapeQuery = (text: string) => text.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, "\\$&");

/** Listeners an artist needs before a search brings them up. */
const WORTH_SUGGESTING = 50;

interface Match {
  id: string;
  name: string;
  /** How many people play them. */
  users: number;
}

/** Everybody whose name fits, best known first. */
async function searchByName(text: string): Promise<Match[]> {
  const words = escapeQuery(text.trim());
  // The last word may still be half typed.
  const query = `artist:"${words}"^4 OR artist:(${words.replace(/\s+/g, " AND ")}*)`;
  const answer = (await callMusicBrainz(
    `/artist?query=${encodeURIComponent(query)}&fmt=json&limit=100`,
  )) as Json | null;
  const found = rows(answer?.artists)
    .map((a) => ({ id: textOf(a.id), name: textOf(a.name) }))
    .filter((a) => a.id && a.name && !NOBODY.has(a.id));
  // MusicBrainz ranks by spelling only, which puts five unknown namesakes
  // ahead of the one that was meant.
  const heard = await Promise.all(found.map((a) => readListeners(a.id, "urgent")));
  return found
    .map((a, i) => ({ ...a, users: heard[i] }))
    .sort((a, b) => b.users - a.users);
}

/**
 * Artists by name, for travelling to one that isn't on screen. Not cached:
 * it answers half-typed words, and nobody types the same half twice.
 */
export async function searchArtists(text: string, limit = 6): Promise<string[]> {
  const names: string[] = [];
  const found = await searchByName(text);
  // Hardly anybody plays the rest, so there is nothing to say about them.
  const known = found.filter((a) => a.users >= WORTH_SUGGESTING);
  for (const { id, name } of known.length ? known : found) {
    const shown = ownNames.get(id) ?? name;
    // Of several namesakes, the best known is the one the name leads to.
    if (names.some((n) => norm(n) === norm(shown))) continue;
    names.push(shown);
    if (!identities.has(norm(shown))) identities.set(norm(shown), { id, recording: "" });
  }
  return names.slice(0, limit);
}

/* ─── answers that ship with the page ────────────────────────────────── */

export interface Seed {
  name: string;
  id: string;
  tags: string[];
  cover: string;
  similar: Neighbour[];
}
