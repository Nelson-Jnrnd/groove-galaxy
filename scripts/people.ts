/**
 * What the build scripts know about artists: how many people play them, what
 * styles they are given, where they are from, and how to write their name in
 * Latin letters.
 */
import { stylesIn } from "../src/lib/artists.ts";
import { ask } from "./ask.ts";

type Json = Record<string, any>;

export const MUSICBRAINZ = "https://musicbrainz.org/ws/2";
export const LISTENBRAINZ = "https://api.listenbrainz.org/1";

export const inParts = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );

/** Fewer listeners than this and there is little to explore from. */
const HEARD = 200;

/** What ListenBrainz has on artists with enough listeners: votes and area. */
export const about = new Map<string, Json>();
export const listeners = new Map<string, number>();

export async function lookUp(ids: string[], least = HEARD) {
  const fresh = ids.filter((id) => !listeners.has(id));
  for (const part of inParts(fresh, 1000)) {
    for (const r of await ask(`${LISTENBRAINZ}/popularity/artist`, { artist_mbids: part })) {
      listeners.set(r.artist_mbid, r.total_user_count ?? 0);
    }
  }
  const heard = fresh.filter((id) => (listeners.get(id) ?? 0) >= least);
  for (const part of inParts(heard, 50)) {
    const found = await ask(
      `${LISTENBRAINZ}/metadata/artist/?inc=tag&artist_mbids=${part.join(",")}`,
    );
    for (const a of found) about.set(a.artist_mbid, a);
  }
  console.log(`${about.size} artists known`);
}

/* ─── votes ──────────────────────────────────────────────────────────── */

export interface Vote {
  name: string;
  count: number;
}

const votes = new Map<string, Vote[]>();

/** The tags people agree on for an artist. */
export function votesOf(id: string): Vote[] {
  let mine = votes.get(id);
  if (!mine) {
    mine = ((about.get(id)?.tag?.artist ?? []) as Json[])
      .map((t) => ({ name: String(t.tag).trim().toLowerCase(), count: Number(t.count) }))
      .filter((t) => t.count > 0);
    votes.set(id, mine);
  }
  return mine;
}

/** The most votes any of these tags got. */
export const most = (list: Vote[], what: RegExp) =>
  Math.max(0, ...list.filter((t) => what.test(t.name)).map((t) => t.count));

/* ─── French rap ─────────────────────────────────────────────────────── */

/**
 * MusicBrainz has no genre for French rap, which is one of the largest
 * scenes there is. It is any kind of rap by somebody French, or called so.
 */
export const FRENCH_RAP = "french rap";
export const RAP =
  /^(?!.*(instrumental|abstract|lo-fi)).*\b(hip[ -]?hop|rap|rapper|trap|trap latino|drill|boom bap)\b(?! metal| rock|.*edm)/;
const FRENCH = /^(french|français|francophone|rap fr|rap français|french (rap|rapper|hip[ -]hop))$/;
/** Their beats are far better known abroad than anybody who raps in French. */
const PRODUCER = /^(instrumental|abstract hip hop|downtempo|trip hop|house|electro)|^electronic/;

export function rapsInFrench(id: string): boolean {
  const list = votesOf(id);
  const rap = most(list, RAP);
  if (!rap || (about.get(id)?.area !== "France" && !most(list, FRENCH))) return false;
  if (most(list, PRODUCER)) return false;
  // A singer or a rock band with one vote for rap isn't a rapper.
  return rap * 2 >= Math.max(...list.map((t) => (FRENCH.test(t.name) ? 0 : t.count)));
}

/** An artist's styles, as the page would read them, and French rap besides. */
export function stylesOf(id: string): string[] {
  const styles = stylesIn(about.get(id)?.tag?.artist ?? []);
  return rapsInFrench(id) ? [FRENCH_RAP, ...styles] : styles;
}

/* ─── names in Latin letters ─────────────────────────────────────────── */

const isLatin = (name: string) => /\p{Script=Latin}/u.test(name);
/** "Чайковский", but not "!!!" or "1995". */
export const needsLatin = (name: string) => /\p{L}/u.test(name) && !isLatin(name);

/**
 * MusicBrainz files artists under a name to sort by, which is in Latin
 * letters whatever the name is in: "Yamashita, Tatsuro".
 */
function latinOf(artist: Json): string {
  const sort = String(artist["sort-name"] ?? "");
  if (!isLatin(sort)) return "";
  const [last, first, ...more] = sort.split(", ");
  // A band is filed as it is written, and several people are left alone.
  return first && !more.length && artist.type !== "Group" ? `${first} ${last}` : sort;
}

/** Latin renderings by artist id, for those of these names that need one. */
export async function latinNames(names: Map<string, string>): Promise<Map<string, string>> {
  const latin = new Map<string, string>();
  const ids = [...names].filter(([, name]) => needsLatin(name)).map(([id]) => id).sort();
  for (const part of inParts(ids, 100)) {
    const query = part.map((id) => `arid:${id}`).join(" OR ");
    const found = await ask(
      `${MUSICBRAINZ}/artist?query=${encodeURIComponent(query)}&fmt=json&limit=100`,
    );
    for (const a of found.artists) {
      const name = latinOf(a);
      if (name) latin.set(a.id, name);
    }
  }
  return latin;
}
