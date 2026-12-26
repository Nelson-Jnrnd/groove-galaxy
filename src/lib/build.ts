/**
 * Building a map, live.
 *
 * Emits as it goes rather than returning once at the end, because the
 * slow part (one similarity call per artist) is exactly the part the
 * map does not need in order to appear. The order is:
 *
 *   1. the artist set, from the library → every bubble exists, correctly sized;
 *   2. similarity streams in → edges accumulate and the layout settles;
 *   3. groups are found once the graph is whole;
 *   4. tags and cover art arrive afterwards, enriching a map already in use.
 */
import * as api from "./artists.ts";
import { norm } from "./names.ts";
import { adjacency, louvain, type Edge, type Neighbour } from "./layout.ts";
import { dayLabel } from "./history.ts";
import { lastPlay, topArtists, type Library, type TopArtist } from "./library.ts";
import { describePeriod, playFloor, type Period } from "./period.ts";

export { norm };

export interface Artist {
  id: number;
  name: string;
  plays: number;
  image: string;
  tags: string[];
  r: number;
  cluster: number;
  similar: { id: number; score: number }[];
  /** Set when their neighbours couldn't be asked for, which isn't having none. */
  unasked?: boolean;
  /**
   * Where the layout currently has this artist. Lives here rather than
   * alongside the layout because the renderer, the hit test and the search
   * all want it, and because these objects are handed to the map once and
   * then filled in as the build progresses — copying them would strand
   * every later update in the builder.
   */
  x: number;
  y: number;
  /**
   * Rendering opacity, 0–1. Always 1 on a normal map; the timeline uses it
   * to fade an artist the listener was not playing in the shown year
   * without disturbing the geometry everything else is placed by.
   */
  alpha?: number;
}

export interface Cluster {
  id: number;
  color: string;
  label: string;
  size: number;
  anchor: string;
  plays: number;
}

/**
 * REQ-2 — the inclusion rule, stated on the page (REQ-3).
 *
 * The cap is what keeps a build to seconds (TP-REQ-14); the floor, which
 * lives with the period (TP-REQ-13), drops the one-play tail.
 */
export const SELECTION = { limit: 300, least: 3 };

/** Bubble radius range, in layout units. */
export const RADIUS = { min: 11, max: 58 };
/** Similarity edges kept per artist, strongest first. */
const EDGES_PER_ARTIST = 10;
/** Below this match score an edge is too weak to mean anything. */
const MIN_MATCH = 0.05;
/**
 * At or above this share of members, a tag names the group outright — it
 * genuinely holds for most of it.
 */
const MIN_LABEL_SHARE = 0.4;
/**
 * Below MIN_LABEL_SHARE but at or above this, a tag still says something
 * real about part of the group, so it's shown with its share attached
 * ("pop · 35%") rather than stated as if it covered everyone. Below this
 * floor a tag is too thin to be worth naming at all, and the label falls
 * back to the group's own artists instead.
 */
const MIN_QUALIFIED_SHARE = 0.2;

/** Muted, tuned for the off-black ground, assigned by group size (OQ-8). */
export const PALETTE = [
  "#e3b23c", "#5fa877", "#6f9fd8", "#c98a9b", "#9b8bd0", "#d98b5f",
  "#6fb3a8", "#b6a98c", "#8fae62", "#cf7f7f", "#7f9ec9", "#c0a5d3",
];

/**
 * REQ-5 / OQ-7 — radius from play count, logarithmically. Play counts run
 * from thousands to tens, so a linear scale would render the tail as dust.
 */
export function radiusFor(plays: number, min: number, max: number) {
  if (max <= min) return (RADIUS.min + RADIUS.max) / 2;
  const t = (Math.log(plays) - Math.log(min)) / (Math.log(max) - Math.log(min));
  return RADIUS.min + (RADIUS.max - RADIUS.min) * Math.pow(t, 0.85);
}

export interface BuildEvents {
  /** Every artist is known: draw them. */
  onArtists: (artists: Artist[], meta: BuildMeta) => void;
  /** More similarity has landed; `done`/`total` drive the progress line. */
  onEdges: (edges: Edge[], done: number, total: number) => void;
  /** The graph is whole and has been grouped. */
  onClusters: (clusters: Cluster[]) => void;
  /** A background detail arrived for one artist (art, or tags). */
  onEnriched: (artist: Artist) => void;
  /** Group names improved once enough tags were in. */
  onLabels: (clusters: Cluster[]) => void;
}

export interface BuildMeta {
  /** Whose listening this is, for the caption of a saved image. */
  title: string;
  description: string;
}

export class EmptyHistoryError extends Error {}

function select(period: Period, top: TopArtist[]): TopArtist[] {
  const floor = playFloor(period, top.map((a) => a.plays));
  return top.filter((a) => a.plays >= floor).slice(0, SELECTION.limit);
}

/** Whether there is a map in this library at all. */
export const isMappable = (library: Library) =>
  select("overall", topArtists(library, "overall").artists).length >= SELECTION.least;

/**
 * Build the map for one period of a library. Returns once the graph and
 * groups are complete; artwork and tags keep arriving through the callbacks
 * after. The answer is how many artists couldn't be looked up.
 */
export async function build(
  library: Library,
  title: string,
  period: Period,
  events: BuildEvents,
): Promise<number> {
  const { artists: top, total } = topArtists(library, period);
  const chosen = select(period, top);
  if (chosen.length < SELECTION.least) throw new EmptyHistoryError();

  const plays = chosen.map((a) => a.plays);
  const minPlays = Math.min(...plays);
  const maxPlays = Math.max(...plays);

  // TP-REQ-15 — sized by plays *in this window*, so an artist with hundreds
  // of lifetime plays and three this month is a small bubble this month.
  const artists: Artist[] = chosen.map((a, i) => ({
    id: i,
    name: a.name,
    plays: a.plays,
    image: "",
    tags: [],
    r: radiusFor(a.plays, minPlays, maxPlays),
    cluster: -1,
    similar: [],
    x: 0,
    y: 0,
  }));

  events.onArtists(artists, {
    title,
    description: describePeriod(period, {
      shown: artists.length,
      total,
      floor: minPlays,
      until: dayLabel(lastPlay(library)),
    }),
  });

  /* ── similarity, streamed ──────────────────────────────────────────── */

  const { pairs, unasked } = await gatherSimilarity(chosen, (done, count, soFar) => {
    events.onEdges(prune(artists, soFar), done, count);
  });

  const edges = prune(artists, pairs);
  attachNeighbours(artists, pairs);
  for (const i of unasked) artists[i].unasked = true;

  /* ── groups ────────────────────────────────────────────────────────── */

  const adj = adjacency(artists.length, edges);
  const clusters = group(artists, adj);
  events.onClusters(clusters);

  /* ── enrichment, after the map is already usable ───────────────────── */

  void enrich(artists, clusters, events);

  return unasked.size;
}

/**
 * One similarity lookup per artist, folded into a pair → strongest-match map.
 *
 * Shared by the normal map and the timeline's reference graph, because it is
 * the same question in both cases: similarity is a fact about the artists,
 * not about when somebody listened to them (TP-PRINCIPLE-1 / TE-REQ-8). The
 * cache is what makes the second caller nearly free.
 */
export async function gatherSimilarity(
  artists: api.Known[],
  onProgress?: (
    done: number,
    total: number,
    pairs: Map<string, number>,
  ) => void,
): Promise<{ pairs: Map<string, number>; unasked: Set<number> }> {
  const unknown = await api.identify(artists);
  /** Artists that couldn't be looked up, by index. */
  const unasked = new Set<number>();
  artists.forEach((a, i) => { if (unknown.has(a.name)) unasked.add(i); });
  const index = new Map(artists.map((a, i) => [norm(a.name), i]));
  /** pair key "i:j" (i<j) → strongest match seen in either direction */
  const pairs = new Map<string, number>();
  let done = 0;

  await Promise.all(
    artists.map(async (artist, self) => {
      const list = await api.similar(artist.name).catch(() => {
        unasked.add(self);
        return [];
      });
      for (const other of list) {
        const j = index.get(norm(other.name));
        if (j === undefined || j === self) continue;
        if (!(other.match >= MIN_MATCH)) continue;
        const key = self < j ? `${self}:${j}` : `${j}:${self}`;
        pairs.set(key, Math.max(pairs.get(key) || 0, other.match));
      }
      done++;
      // Republish the graph periodically rather than per artist — the
      // layout only needs to know roughly as often as it can react.
      if (done % 15 === 0 || done === artists.length) {
        onProgress?.(done, artists.length, pairs);
      }
    }),
  );
  return { pairs, unasked };
}

/** Keep each artist's strongest edges, so one hub can't dominate the map. */
export function prune(artists: Artist[], pairs: Map<string, number>): Edge[] {
  const perNode: { other: number; w: number }[][] = artists.map(() => []);
  for (const [key, w] of pairs) {
    const [a, b] = key.split(":").map(Number);
    perNode[a].push({ other: b, w });
    perNode[b].push({ other: a, w });
  }
  const kept = new Map<string, number>();
  perNode.forEach((entries, i) => {
    entries.sort((x, y) => y.w - x.w);
    for (const { other, w } of entries.slice(0, EDGES_PER_ARTIST)) {
      kept.set(i < other ? `${i}:${other}` : `${other}:${i}`, w);
    }
  });
  return [...kept].map(([key, w]) => {
    const [a, b] = key.split(":").map(Number);
    return { a, b, w };
  });
}

/** Each artist's closest neighbours, for the detail panel (REQ-13/15). */
export function attachNeighbours(artists: Artist[], pairs: Map<string, number>) {
  const perNode: { other: number; w: number }[][] = artists.map(() => []);
  for (const [key, w] of pairs) {
    const [a, b] = key.split(":").map(Number);
    perNode[a].push({ other: b, w });
    perNode[b].push({ other: a, w });
  }
  perNode.forEach((entries, i) => {
    entries.sort((x, y) => y.w - x.w);
    artists[i].similar = entries
      .slice(0, 6)
      .map(({ other, w }) => ({ id: other, score: w }));
  });
}

/** Louvain community detection over the similarity graph — emergent, not authored. */
export function group(artists: Artist[], adj: Neighbour[][]): Cluster[] {
  const labels = louvain(artists.length, adj);
  const groups = new Map<number, number[]>();
  for (let i = 0; i < artists.length; i++) {
    // An artist linked to nobody belongs to no group. Having that in common
    // with a few others doesn't make them alike.
    if (!adj[i].length) continue;
    const key = labels[i];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(i);
  }
  // Two artists are not a cluster.
  const real = [...groups.values()].filter((m) => m.length >= 3);
  real.sort((a, b) => b.length - a.length);

  for (const a of artists) a.cluster = -1;
  return real.map((members, id) => {
    for (const m of members) artists[m].cluster = id;
    const byPlays = [...members].sort(
      (a, b) => artists[b].plays - artists[a].plays,
    );
    return {
      id,
      color: PALETTE[id % PALETTE.length],
      // Until tags arrive, name a group after the artist at its heart.
      // Derived, honest, and free — no extra call to make the map usable.
      label: `around ${artists[byPlays[0]].name}`,
      size: members.length,
      anchor: artists[byPlays[0]].name,
      plays: members.reduce((s, m) => s + artists[m].plays, 0),
    };
  });
}

/**
 * Name a group by its own artists, for when no tag is common enough among
 * its members to name it honestly. The two most-played, plus a count of the
 * rest — cheap to read, and it can't claim anything the group doesn't
 * actually contain.
 */
function fallbackLabel(members: Artist[]): string {
  const byPlays = [...members].sort((a, b) => b.plays - a.plays);
  if (byPlays.length <= 3) {
    const names = byPlays.map((a) => a.name);
    return names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
  }
  const [first, second] = byPlays;
  const rest = byPlays.length - 2;
  return `${first.name}, ${second.name} & ${rest} other${rest === 1 ? "" : "s"}`;
}

/**
 * Cover art and tags, fetched once the map is already on screen. Tags then
 * upgrade each group's name from its anchor artist to whichever tag is most
 * distinctive to its members (OQ-4) — common inside the group and rare
 * outside it, so they don't all come out called "electronic".
 */
export async function enrich(
  artists: Artist[],
  clusters: Cluster[],
  events: BuildEvents,
) {
  const art = Promise.all(
    artists.map(async (artist) => {
      const url = await api.artwork(artist.name).catch(() => "");
      if (url) {
        artist.image = url;
        events.onEnriched(artist);
      }
    }),
  );

  const tagLists = await Promise.all(
    artists.map(async (artist) => {
      const list = await api.tags(artist.name).catch(() => []);
      artist.tags = list.slice(0, 4);
      if (list.length) events.onEnriched(artist);
      return list;
    }),
  );

  const globalCounts = new Map<string, number>();
  for (const list of tagLists) {
    for (const tag of list) {
      globalCounts.set(tag, (globalCounts.get(tag) || 0) + 1);
    }
  }

  let improved = false;
  for (const cluster of clusters) {
    const members = artists.filter((a) => a.cluster === cluster.id);
    const local = new Map<string, number>();
    for (const m of members) {
      for (const tag of tagLists[m.id]) {
        local.set(tag, (local.get(tag) || 0) + 1);
      }
    }
    let best = "";
    let bestScore = 0;
    let bestShare = 0;
    for (const [tag, count] of local) {
      if (count < 2) continue;
      const share = count / members.length;
      if (share < MIN_QUALIFIED_SHARE) continue;
      const distinctiveness = count / (globalCounts.get(tag) || count);
      const score = share * Math.pow(distinctiveness, 1.5);
      if (score > bestScore) {
        bestScore = score;
        best = tag;
        bestShare = share;
      }
    }
    // A tag that only covers part of the group says so, rather than
    // reading as if it covered everyone; a group with no tag common enough
    // to be worth naming is named after its own artists instead.
    cluster.label = !best
      ? fallbackLabel(members)
      : bestShare >= MIN_LABEL_SHARE
        ? best
        : `${best} · ${Math.round(bestShare * 100)}%`;
    improved = true;
  }
  if (improved) events.onLabels(clusters);

  await art;
}
