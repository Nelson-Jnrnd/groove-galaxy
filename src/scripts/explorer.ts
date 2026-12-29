/**
 * Exploration Mode — travelling between artist Systems.
 *
 * The Galaxy stays exactly where it was, underneath this: same artists,
 * same coordinates, same focused region. What this module draws is a
 * different *level* of navigation — one artist at the centre, the artists
 * ListenBrainz says are closest to it arranged around them, and a trail showing
 * how the visitor got there (EXP-PRINCIPLE-1, §14).
 *
 * Two rules shape almost everything here:
 *
 *   1. an artist outside the Galaxy is marked as being outside it, and never
 *      claims a cluster it was never clustered into (§7);
 *   2. nothing is fetched until it is travelled to. One hop outward is one
 *      similarity lookup, which is what lets this go on indefinitely
 *      without downloading the whole of ListenBrainz (EXP-PRINCIPLE-3,
 *      EXP-REQ-13/24).
 *
 * What is on screen is the page in `focus.ts`; this decides who is on it.
 * Opening a family of styles shows that family alone, and pulls in more of it
 * from two sources: the anchor's own matches that were ranked but cut for
 * space (`System.overflow`), then, since a style rarely dominates that list,
 * whoever is close to the artists on screen in that style (EXP-REQ-9a).
 *
 * The same page also works with nobody's listening behind it (`Discovery`
 * below). Then a genre can be in the middle too, with its artists around it,
 * and played and new mean nothing.
 */
import { FRESH, SOFT, UNCLUSTERED } from "../lib/look.ts";
import { norm, type Artist, type Cluster } from "../lib/build.ts";
import {
  back,
  beginExploration,
  buildGenreSystem,
  buildSystem,
  currentAnchor,
  deadEnd,
  describeSystem,
  galaxyIndex,
  previousAnchor,
  sortByStyle,
  travel,
  type ExploreNode,
  type ExploreOrigin,
  type ExploreState,
  type System,
  type TrailEntry,
} from "../lib/explore.ts";
import * as api from "../lib/artists.ts";
import {
  allArtists,
  artistsOf,
  findGenre,
  nearMisses,
  searchGenres,
  type Genre,
  type GenreArtist,
  type GenreFile,
} from "../lib/genres.ts";
import { familyColor, familyOf, genreColor } from "../lib/sky.ts";
import { readable } from "../lib/names.ts";
import { samePlace, type Place } from "../lib/viewstate.ts";
import { fold, wireFinder, type Suggestion } from "./finder.ts";
import { mountFocus } from "./focus.ts";
import { announce, listenUrl, watchUrl } from "./map.ts";
import { isNarrow, keyIsTaken } from "./panel.ts";

/** How many artists fit around a place on a small screen. */
const FEWER_ARTISTS = 12;
/**
 * Covers, listener counts and styles arrive one answer at a time, over several
 * seconds on a slow connection. Each would set the page again, so they wait
 * until it has been quiet for a moment, though never longer than the maximum.
 */
const QUIET_MS = 400;
const MAX_WAIT_MS = 1800;
/** How many extra artists opening a family can pull in. */
const FOCUS_LIMIT = 40;

const $ = <T extends HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

const plural = (n: number, one: string, many = one + "s") =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/* ─── finding somewhere to go ────────────────────────────────────────── */

export const NOTHING_BY_THAT_NAME = "No genre or artist by that name. Check the spelling.";

/** An artist to go to, in the script it was typed in or else a readable one. */
export function artistRow(
  { name, id }: { name: string; id?: string },
  go: (place: Place) => void,
  typed: string,
): Suggestion {
  return {
    name: fold(name).includes(fold(typed)) ? name : readable(name),
    note: "artist",
    color: SOFT,
    run: () => go({ kind: "artist", name, id }),
  };
}

const genreRow = (genre: Genre, go: (place: Place) => void): Suggestion => ({
  name: genre.name,
  note: "genre",
  kind: "genre",
  color: genreColor(genre),
  run: () => go({ kind: "genre", name: genre.name }),
});

/** How many genres a half-typed word brings up before the artists do. */
const GENRE_ROWS = 4;

/** Genres and well-known artists for what was typed, without asking anybody. */
export function suggestPlaces(
  file: GenreFile,
  query: string,
  go: (place: Place) => void,
): Suggestion[] {
  const meant = findGenre(file, query)?.name;
  const genres = searchGenres(file, query, GENRE_ROWS).map(
    (genre): Suggestion => ({ ...genreRow(genre, go), meant: genre.name === meant }),
  );
  const rankOf = (name: string) => {
    const at = fold(name).indexOf(query);
    if (at < 0) return 4;
    if (fold(name) === query) return 0;
    const whole = ` ${fold(name)} `.includes(` ${query} `);
    return whole ? 1 : at === 0 ? 2 : 3;
  };
  const rank = ({ name, latin }: GenreArtist) =>
    Math.min(rankOf(name), latin ? rankOf(latin) : 4);
  const artists = allArtists(file)
    .map((a) => ({ name: a.name, id: a.id, rank: rank(a) }))
    .filter((a) => a.rank < 4)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 6);
  if (!genres.length && !artists.length) {
    return nearMisses(file, query).map((near) => ({
      ...(near.kind === "genre" ? genreRow(near.genre, go) : artistRow(near.artist, go, query)),
      guess: true,
    }));
  }
  const rows = artists.map((a) => artistRow(a, go, query));
  // Somebody who typed a whole name wants that, also if it is only the last
  // one ("bach"), unless a genre has the same word in it ("bachata" hasn't).
  const named = genres.some((g) => rankOf(g.name) < 2);
  const first = meant ? 0 : artists.filter((a) => a.rank === 0 || (a.rank === 1 && !named)).length;
  return [...rows.slice(0, first), ...genres, ...rows.slice(first)];
}

/* ─── the host ───────────────────────────────────────────────────────── */

export interface ExplorerHost {
  stage: HTMLDivElement;
  /** Where this exploration began — what `Return to Galaxy` goes back to. */
  origin: ExploreOrigin;
  /** Where to open first. Only a `discovery` can start at a genre. */
  anchor: Place;
  /**
   * Where that artist's bubble sat on the Galaxy map, in stage pixels, so
   * the artist can fly in from there instead of just appearing in the
   * middle (review — "the clicked bubble becomes the anchor"). Absent when
   * there was no bubble to fly from (opened straight from a URL).
   */
  entryFrom?: { x: number; y: number };
  /** Somebody was using the keyboard focus, so it has to land in here. */
  takeFocus: boolean;
  /** The Galaxy underneath: what counts as known territory (§3, §18). */
  artists: Artist[];
  clusters: Cluster[];
  /**
   * Somebody chose a new centre. The controller owns the URL, not this.
   * `instead` says that the place it is asked from never opened, so that
   * there is nothing there to come back to.
   */
  onTravel: (place: Place, instead?: boolean) => void;
  /** `previous` is null where the exploration started. */
  onBack: (previous: Place | null) => void;
  /** A hop led nowhere; this is the place still on screen. */
  onFailed: (stillAt: Place) => void;
  onExit: () => void;
  /** Set when this isn't an excursion from a Galaxy at all. */
  discovery?: Discovery;
}

/** What exploring from a genre or an artist needs instead of a Galaxy. */
export interface Discovery {
  genres: GenreFile;
  /** Where the genres are that aren't in there. */
  moreUrl: string;
  /** How often the visitor played somebody, if they imported a history. */
  playsOf: (name: string) => number;
  /** The way here, when a reload interrupted it. */
  route: Place[];
  /** The way so far, to be kept with the address. */
  onArrived: (route: Place[]) => void;
  /** Back to choosing where to start. */
  onRestart: () => void;
  /** The first place there was to open doesn't exist. */
  onUnknown: (message: string) => void;
}

export interface Explorer {
  /**
   * Show this place's System, wherever the request came from. `route` is the
   * way there, when going back or forward leads off the one on screen.
   */
  travelTo(place: Place, route?: Place[]): void;
  /** It is on its way out, and only has to look the same until then. */
  retire(): void;
  /** The listening history it draws on is another one now, or gone. */
  refresh(): void;
  destroy(): void;
}

export function startExplorer(host: ExplorerHost): Explorer {
  const { stage } = host;
  const shell = $<HTMLDivElement>("explore");
  const statusLine = $<HTMLParagraphElement>("explore-status");
  const backBtn = $<HTMLButtonElement>("explore-back");
  const exitBtn = $<HTMLButtonElement>("explore-exit");
  const statusBox = $<HTMLDivElement>("explore-status-box");
  const retryBtn = $<HTMLButtonElement>("explore-retry");
  const life = new AbortController();
  const signal = life.signal;
  let dead = false;

  const { discovery } = host;
  const galaxy = galaxyIndex(host.artists);
  const saveData = Boolean(
    (navigator as Navigator & { connection?: { saveData?: boolean } })
      .connection?.saveData,
  );

  const alongRoute = ([first, ...rest]: Place[]) =>
    rest.reduce(
      (way, stop) => travel(way, entryFor(stop)),
      beginExploration(host.origin, entryFor(first)),
    );
  let state: ExploreState = alongRoute(
    discovery?.route.length ? discovery.route : [host.anchor],
  );
  let system: System | null = null;
  /** The first place there was to open wouldn't. */
  let stranded = false;
  const goTo = (to: Place) => host.onTravel(to, stranded && !system);
  /** A name as it is shown. Galaxies have always shown them as they are. */
  const shown = (name: string) => (discovery ? readable(name) : name);
  /** True when the only way out of this System is the way in (§22). */
  let stuck = false;
  /** The artist or genre in the middle while its System is on its way. */
  let expected: ExploreNode | null = null;
  /** Collects what arrives late into one new setting of the page. */
  let settleTimer = 0;
  let settleBy = 0;
  /** The genre at the centre, when it isn't an artist. */
  let currentGenre: Genre | null = null;
  /** The styles of the artist at the centre, or those close to the genre. */
  let anchorStyles: string[] = [];
  /** Bumped when a System appears; enrichment meant for an old one is dropped. */
  let hop = 0;
  /** Bumped on every request to go somewhere; only the latest may arrive. */
  let request = 0;
  /**
   * The one family of styles being shown (EXP-REQ-9a), or null. Reset on
   * every hop — it belongs to the System it was opened in, not the trail.
   */
  let focusedFamily: string | null = null;
  /**
   * Extra artists pulled in from `system.overflow` because they share the
   * focused tag (review — "more artists of that tag are shown"). Cleared
   * whenever focus changes or clears, so at most one tag's expansion is
   * ever showing.
   */
  let expansion: ExploreNode[] = [];
  if (shell) shell.hidden = false;
  /* ── travelling ───────────────────────────────────────────────────── */

  /** An artist by name, with the id that a shared link needs. */
  const placeOf = ({ name, id }: { name: string; id?: string }): Place =>
    discovery ? { kind: "artist", name, id: id ?? api.knownId(name) } : { kind: "artist", name };

  /** The place a stop on the trail stands for. */
  const placeAt = (stop: TrailEntry): Place =>
    stop.kind === "genre" ? { kind: "genre", name: stop.name } : placeOf(stop);

  function entryFor(place: Place): TrailEntry {
    const { name } = place;
    if (discovery) {
      const stop: TrailEntry = { name, kind: place.kind, status: "frontier" };
      return place.id ? { ...stop, id: place.id } : stop;
    }
    const known = galaxy.get(norm(name));
    return {
      name: known ? known.name : name,
      status: known ? "galaxy" : "frontier",
    };
  }

  /** `retry` is the artist a "Try again" beside the message would open. */
  function setStatus(text: string, retry: Place | null = null) {
    window.clearTimeout(slowTimer);
    if (statusLine) statusLine.textContent = text;
    if (statusBox) statusBox.hidden = !text;
    if (retryBtn) {
      retryBtn.hidden = !retry;
      retryBtn.onclick = retry ? () => {
        if (system) goTo(retry);
        else void open(retry);
      } : null;
    }
  }

  /**
   * One hop. EXP-REQ-13 — exactly one similarity lookup, for exactly the
   * artist being travelled to, and only when it is actually travelled to.
   */
  /** A hop has been asked for and hasn't arrived or failed yet. */
  let underway = false;
  /** Says so when an answer takes unusually long. */
  let slowTimer = 0;
  const SLOW_MS = 8000;

  async function open(place: Place) {
    if (discovery) return discover(place, discovery);
    const token = ++request;
    underway = true;
    // The trail only moves once there is somewhere to stand: a hop that
    // fails leaves the visitor, and the breadcrumb, where they were.
    const next = travel(state, entryFor(place));
    const anchorName = currentAnchor(next).name;
    if (!system) expect(anchorName);
    setStatus(`Mapping the area around ${anchorName}…`);

    let similar: api.SimilarArtist[];
    try {
      similar = await api.similar(anchorName, { urgent: true });
    } catch {
      // §22 — a failed lookup never takes the exploration down with it.
      if (dead || token !== request) return;
      underway = false;
      setStatus(`Couldn't map the area around ${anchorName}.`, placeOf({ name: anchorName }));
      announce(`Couldn't map the area around ${anchorName}.`);
      if (system) host.onFailed(placeOf(system.anchor));
      return;
    }
    if (dead || token !== request) return;
    underway = false;

    state = next;
    const previous = previousAnchor(state);
    hop++;
    show(
      buildSystem({
        anchor: anchorName,
        similar,
        galaxy,
        explored: state.explored,
        previous: previous ? previous.name : null,
      }),
    );
  }

  /**
   * One hop with no Galaxy behind it, to an artist or a genre. As above, the
   * trail only moves on arrival, and a hop that fails leaves everything be.
   */
  async function discover(place: Place, about: Discovery, route: Place[] = []) {
    const { genres, moreUrl, onArrived } = about;
    const token = ++request;
    underway = true;
    const genre = place.kind === "genre" ? findGenre(genres, place.name) : null;
    const anchorName = genre?.name ?? place.name;
    const shownName = genre?.name ?? shown(place.name);
    const stop = entryFor({ ...place, name: anchorName });
    let next: ExploreState;
    if (route.length) {
      next = alongRoute(route);
      next = { ...next, explored: new Set([...state.explored, ...next.explored]) };
    } else {
      // Where it was stranded is no stop on the way to anywhere.
      const from = stranded && !system && !samePlace(placeAt(currentAnchor(state)), place)
        ? back(state)
        : state;
      next = from ? travel(from, stop) : beginExploration(host.origin, stop);
    }
    const lost = () => dead || token !== request;
    const fail = (message: string, again: boolean) => {
      underway = false;
      if (!system) {
        stranded = true;
        // There is nothing to try again and nothing to look at.
        if (!again) {
          window.clearTimeout(slowTimer);
          about.onUnknown(message);
          return;
        }
      }
      const offline = again && navigator.onLine === false;
      const said = offline ? "You're offline. Reconnect to keep exploring." : message;
      setStatus(said, again ? place : null);
      announce(said);
      if (system) host.onFailed(placeAt(currentAnchor(state)));
    };

    if (place.kind === "genre" && !genre) {
      fail(`We don't know a genre called “${place.name}”.`, false);
      return;
    }
    if (!system) {
      // Nothing to look at yet, so where this is going stands there alone.
      state = next;
      currentGenre = genre;
      expect(anchorName, place.id);
    }
    setStatus(genre ? `Finding ${shownName} artists…` : `Finding artists near ${shownName}…`);
    slowTimer = window.setTimeout(() => {
      if (!lost()) setStatus("Still looking. The music databases are slow right now.");
    }, SLOW_MS);

    let found: System;
    let styles: string[] = [];
    const previous = previousAnchor(next);
    const small = isNarrow() || window.matchMedia("(max-height: 30rem)").matches;
    const limit = small ? FEWER_ARTISTS : undefined;
    try {
      if (genre) {
        const members = await membersOf(genre, genres, moreUrl);
        if (lost()) return;
        api.introduce(members);
        found = buildGenreSystem(
          genre.name,
          members.map((m) => ({ ...m, styles: genresAmong(m.tags, genre.name) })),
          next.explored,
          { keep: previous?.kind === "artist" ? previous : null, limit },
        );
      } else {
        const { id } = place;
        const [similar, tags] = await Promise.all([
          api.similar(place.name, { urgent: true, id }),
          api.tags(place.name, { urgent: true, id }).catch(() => []),
        ]);
        styles = tags;
        found = buildSystem({
          anchor: place.name,
          similar: similar.map((s) => ({ ...s, styles: genresAmong(s.styles ?? []) })),
          galaxy,
          explored: next.explored,
          previous: previous?.kind === "artist" ? previous.name : null,
          previousId: previous?.id,
          reserve: 0,
          limit,
        });
        found.anchor.id = id ?? api.knownId(place.name);
      }
    } catch {
      if (!lost()) fail(`Couldn't open ${shownName} just now.`, true);
      return;
    }
    if (lost()) return;
    if (!genre && !found.anchor.id) {
      fail(`We couldn't find an artist called “${place.name}”.`, false);
      return;
    }
    sortByStyle(found.neighbours);
    underway = false;
    state = next;
    currentGenre = genre;
    anchorStyles = genre
      ? genre.related
      : genresAmong(styles).slice(0, 5);
    hop++;
    show(found);
    onArrived(state.trail.map(placeAt));
  }

  /** The styles that are genres one could go to, by the names they go by here. */
  function genresAmong(styles: string[], besides = ""): string[] {
    const found = styles.map((style) => findGenre(discovery!.genres, style)?.name);
    return [...new Set(found.filter((name) => name !== undefined && name !== besides))] as string[];
  }

  async function membersOf(genre: Genre, file: GenreFile, moreUrl: string): Promise<GenreArtist[]> {
    // If the second file can't be had, asking MusicBrainz may still work.
    const shipped = await artistsOf(file, genre.name, moreUrl).catch(() => null);
    if (shipped) return shipped;
    known ??= new Set(file.names);
    return api.lookUpGenre(genre.name, known);
  }
  /** Every genre there is, for telling a genre from any other tag. */
  let known: Set<string> | null = null;

  /** Everybody on the page besides the one in the middle. */
  const currentNodes = () => {
    if (!system) return [];
    if (!focusedFamily) return system.neighbours;
    return [
      ...system.neighbours.filter((n) => familyOf(n.tag) === focusedFamily),
      // Found through somebody else, so their own style has the last word.
      ...expansion.filter((n) => !n.tag || familyOf(n.tag) === focusedFamily),
    ];
  };

  /** Show where this is going before anything is known about who is there. */
  function expect(name: string, id?: string) {
    expected = { name, image: "", status: "frontier", ...(id && { id }) };
    paintPage();
  }

  function show(next: System) {
    clearTimeout(settleTimer);
    settleTimer = 0;
    system = next;
    expected = null;
    focusedFamily = null;
    expansion = [];
    stuck = deadEnd(next, previousAnchor(state)?.name ?? null);
    paintPage();
    if (discovery) {
      const said = describePlace(next);
      setStatus(next.neighbours.length >= 3 && !stuck ? "" : said);
      announce(said);
      void loadEnrichment(hop, currentGenre ? next.neighbours : [next.anchor, ...next.neighbours]);
      return;
    }
    setStatus(
      stuck
        ? next.neighbours.length || galaxy.has(norm(next.anchor.name))
          ? "No further strong connections found here. Go back, or return to your map."
          : `Nobody is listed as close to “${next.anchor.name}”. If the name looks off, search for it above.`
        : "",
    );
    announce(
      stuck
        ? `Exploring ${next.anchor.name}. No further strong connections found here.`
        : describeSystem(next),
    );
    void loadEnrichment(hop, [next.anchor, ...next.neighbours]);
  }

  /** A place with no Galaxy to compare it to, in a sentence. */
  function describePlace({ anchor: { name: known }, neighbours }: System): string {
    const name = shown(known);
    const count = plural(neighbours.length, "artist");
    if (currentGenre) {
      if (!neighbours.length) return `Nobody is filed under ${name} yet. Go back, or try another genre.`;
      return neighbours.length < 3
        ? `Few artists are filed under ${name} yet.`
        : `${name}. ${count} of this genre around it.`;
    }
    if (!stuck) return `${name}. ${count} close to them.`;
    return anchorStyles.length
      ? `Not enough listening data to say who is close to ${name}. Try one of their genres.`
      : `Not enough data about ${name} to go further. Go back, or search for somebody else.`;
  }

  /** Something arrived late; set the page again once it has gone quiet. */
  function settle() {
    const now = performance.now();
    if (!settleTimer) settleBy = now + MAX_WAIT_MS;
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      settleTimer = 0;
      if (discovery && system) sortByStyle(system.neighbours);
      paintPage();
    }, Math.min(QUIET_MS, Math.max(0, settleBy - now)));
  }

  /** Show one family of styles alone, or everybody again. */
  function setFocus(family: string) {
    if (!system) return;
    focusedFamily = focusedFamily === family ? null : family;
    expansion = [];
    paintPage();
    announce(focusedFamily ? `Only ${focusedFamily}.` : "Every style.");
    if (focusedFamily) void expandFocus(focusedFamily);
  }

  /**
   * The anchor's own similarity list already holds more matches than a
   * System ever shows (`buildSystem`'s `overflow`, EXP-REQ-9). Focusing a
   * tag is the one moment worth spending a burst of lookups on: which of
   * those hidden candidates share it. Nothing here is a new similarity
   * request (EXP-PRINCIPLE-3 stays intact) — only tag lookups, and only
   * for artists the anchor was already shown to be close to.
   */
  async function expandFocus(family: string) {
    if (!system) return;
    const token = hop;

    // First, the cheap source: candidates the anchor's own similarity
    // list already ranked but had no room for. These carry a real match
    // to the anchor, so they place properly once their tag is confirmed.
    const pool = system.overflow.filter((n) => !n.tag).slice(0, FOCUS_LIMIT);
    await Promise.all(
      pool.map(async (n) => {
        const tags = await api.tags(n.name, { urgent: true }).catch(() => []);
        if (tags.length) n.tag = tags[0];
      }),
    );
    if (dead || token !== hop || focusedFamily !== family || !system) return;
    const direct = system.overflow.filter((n) => familyOf(n.tag) === family);

    // That alone is often thin or empty, because a style rarely dominates
    // the anchor's own list. So cast wider: whoever is close to the artists on
    // screen in this family. That is the kind of lookup travelling spends one
    // of per hop (EXP-REQ-13), several of them here and only on request. These
    // artists have no similarity to the anchor to report, and their own style
    // is left for the usual lookup to confirm.
    const shown = new Set(
      [system.anchor.name, ...currentNodes().map((n) => n.name), ...direct.map((n) => n.name)]
        .filter((n): n is string => !!n)
        .map(norm),
    );
    const seeds = currentNodes()
      .filter((n) => familyOf(n.tag) === family)
      .map((n) => n.name)
      .slice(0, 10);
    const found = new Map<string, ExploreNode>();
    await Promise.all(
      seeds.map(async (seedName) => {
        const list = await api.similar(seedName, { urgent: true }).catch(() => []);
        for (const entry of list.slice(0, 20)) {
          const key = norm(entry.name);
          if (!key || shown.has(key) || found.has(key)) continue;
          found.set(key, describeExpansion(entry.name.trim()));
        }
      }),
    );
    if (dead || token !== hop || focusedFamily !== family || !system) return;

    const matches = [...direct, ...found.values()].slice(0, FOCUS_LIMIT);
    if (!matches.length) return;
    expansion = matches;
    paintPage();
    void loadEnrichment(hop, matches);
  }

  /** A second-degree candidate: known territory if it's in the Galaxy,
   * otherwise a plain Frontier node — no match to the anchor to report,
   * unlike `describe` in explore.ts, which always has one. */
  function describeExpansion(name: string): ExploreNode {
    const key = norm(name);
    const known = galaxy.get(key);
    if (known) {
      return {
        name: known.name,
        image: known.image,
        status: "galaxy",
        galaxyArtistId: known.id,
        clusterId: known.cluster >= 0 ? known.cluster : undefined,
      };
    }
    return {
      name,
      image: "",
      status: state.explored.has(key) ? "explored" : "frontier",
    };
  }

  /**
   * §13 / EXP-REQ-20 — artwork, popularity and style are all background
   * enrichment for the artists actually on screen: the System is already
   * complete and readable without any of it. Nothing is prefetched for
   * artists that merely *might* be travelled to next.
   */
  async function loadEnrichment(token: number, nodes: ExploreNode[]) {
    const late = () => dead || token !== hop;
    await Promise.all(
      nodes.map(async (node) => {
        const about = { urgent: true, id: node.id };
        await Promise.all([
          (async () => {
            if (saveData || node.image) return;
            const url = await api.artwork(node.name, about).catch(() => "");
            if (late() || !url) return;
            node.image = url;
            settle();
          })(),
          (async () => {
            if (node.listeners !== undefined) return;
            const value = await api.listeners(node.name, about).catch(() => null);
            if (late() || !value) return;
            node.listeners = value;
            settle();
          })(),
          (async () => {
            if (node.tag) return;
            const found = await api.tags(node.name, about).catch(() => []);
            if (late() || !found.length) return;
            if (discovery) node.styles = genresAmong(found, currentGenre?.name);
            const [style] = node.styles ?? found;
            if (!style) return;
            node.tag = style;
            settle();
          })(),
        ]);
      }),
    );
  }

  /* ── the page ─────────────────────────────────────────────────────── */

  const page = mountFocus(stage, signal, host.entryFrom);

  function paintPage() {
    const anchor = system?.anchor ?? expected;
    if (!anchor) return;
    const genre = currentGenre;
    const { name } = anchor;
    const own = galaxy.get(norm(name));
    const group = own && host.clusters[own.cluster];
    const plays = own?.plays ?? (genre ? 0 : discovery?.playsOf(name) ?? 0);
    const rank = own ? host.artists.filter((a) => a.plays > own.plays).length + 1 : 0;
    const words = genre ? `${name} music` : name;
    let facts = "";
    if (genre) facts = "The best known, and some that fit it closely.";
    else if (plays) facts = `${plural(plays, "play")}${rank ? `, number ${rank} on this map.` : " in your history."}`;
    else if (!discovery) facts = "Not on this map yet.";
    page.paint({
      name,
      image: saveData || genre ? "" : own?.image || anchor.image,
      facts,
      styles: discovery
        ? anchorStyles.slice(0, 3)
        : own?.tags.slice(0, 3) ?? (anchor.tag ? [anchor.tag] : []),
      color: genre ? genreColor(genre) : group?.color ?? familyColor(familyOf(anchorStyles[0] ?? anchor.tag)),
      links: [
        {
          site: "Spotify",
          href: genre ? `https://open.spotify.com/search/${encodeURIComponent(name)}` : listenUrl(name),
        },
        { site: "YouTube", href: watchUrl(words) },
      ],
      nodes: currentNodes().map((n) => {
        const image = saveData ? "" : n.image;
        // Until more is known, somebody belongs where they were found.
        const tag = n.tag ?? focusedFamily ?? genre?.name;
        return { ...n, image, tag };
      }),
      waiting: !system,
      only: focusedFamily,
      marksNew: !discovery,
      shown,
      go: (node) => goTo(placeOf(node)),
      open: setFocus,
      visit: discovery ? (style) => goTo({ kind: "genre", name: style }) : undefined,
    });
  }

  /* ── controls ─────────────────────────────────────────────────────── */

  backBtn?.addEventListener("click", () => {
    // One step back along the trail, or out of exploration entirely when
    // this is where it started (EXP-REQ-19).
    const before = back(state);
    host.onBack(before ? placeAt(currentAnchor(before)) : null);
  }, { signal });
  // Without a listener's map, the way out is the genres it started from.
  exitBtn?.addEventListener("click", () => (discovery ? discovery.onRestart() : host.onExit()), { signal });
  if (exitBtn) exitBtn.textContent = discovery ? "Genres" : "Map";

  const search = $<HTMLInputElement>("explore-search");
  const results = $<HTMLUListElement>("explore-results");
  const finder = search && results
    ? wireFinder({
        input: search,
        list: results,
        signal,
        // What is on screen, then the rest of this Galaxy.
        local: (query) => {
          if (discovery) return suggestPlaces(discovery.genres, query, goTo);
          const seen = new Set<string>();
          return [
            ...currentNodes(),
            ...host.artists.map((a) => ({ name: a.name, status: "galaxy" as const })),
          ]
            .filter((n) => {
              const key = norm(n.name);
              if (seen.has(key) || !fold(n.name).includes(query)) return false;
              seen.add(key);
              return true;
            })
            .map((n) => suggestion(n.name, n.status === "galaxy"));
        },
        remote: async (text) =>
          (await api.searchArtists(text, 12)).map((artist) =>
            discovery
              ? artistRow(artist, goTo, text)
              : suggestion(artist.name, galaxy.has(norm(artist.name))),
          ),
        patient: Boolean(discovery),
        empty: discovery ? NOTHING_BY_THAT_NAME : "No artist by that name.",
      })
    : null;

  function suggestion(name: string, known: boolean) {
    return {
      name,
      note: known ? "played" : "new",
      color: known ? UNCLUSTERED : FRESH,
      run: () => goTo(placeOf({ name })),
    };
  }
  if (search) search.placeholder = discovery ? "Go to any genre or artist…" : "Go to any artist…";
  const searchLabel = shell?.querySelector('label[for="explore-search"]');
  if (searchLabel) searchLabel.textContent = discovery ? "Go to any genre or artist" : "Go to any artist";
  results?.setAttribute("aria-label", discovery ? "Matching genres and artists" : "Matching artists");

  window.addEventListener("keydown", (e) => {
    if (keyIsTaken(e)) return;
    if (e.key === "Escape") {
      // One layer at a time: the open family, then the way out.
      if (focusedFamily) setFocus(focusedFamily);
      else if (!discovery) host.onExit();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "/" && search) {
      e.preventDefault();
      search.focus();
    }
  }, { signal });

  if (host.takeFocus) backBtn?.focus({ preventScroll: true });
  void open(host.anchor);

  return {
    travelTo(place: Place, route: Place[] = []) {
      if (dead) return;
      if (system && samePlace(placeAt(currentAnchor(state)), placeAt(entryFor(place)))) {
        // Already there. Whatever was on its way isn't wanted any more; a
        // failure that has just been reported stays readable.
        if (underway) {
          request++;
          underway = false;
          setStatus("");
        }
        return;
      }
      if (discovery) void discover(place, discovery, route);
      else void open(place);
    },
    retire() {
      request++;
      underway = false;
      window.clearTimeout(slowTimer);
      life.abort();
    },
    refresh: paintPage,
    destroy() {
      dead = true;
      window.clearTimeout(slowTimer);
      life.abort();
      page.destroy();
      clearTimeout(settleTimer);
      finder?.clear();
      setStatus("");
      if (shell) shell.hidden = true;
    },
  };
}
