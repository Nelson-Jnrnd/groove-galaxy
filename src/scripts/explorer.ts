/**
 * Exploration Mode — travelling between artist Systems.
 *
 * The Galaxy stays exactly where it was, underneath this: same artists,
 * same coordinates, same focused region. What this module draws is a
 * different *level* of navigation — one artist at the centre, the artists
 * ListenBrainz says are closest to it arranged around them, and a trail showing
 * how the visitor got there (EXP-PRINCIPLE-1, §14).
 *
 * Three rules shape almost everything here:
 *
 *   1. distance from the centre is similarity, angle is style, and size is
 *      how widely known an artist is — three different questions, three
 *      different channels, never doubled up and never bigger than the
 *      anchor itself (EXP-REQ-10/10a/11);
 *   2. an artist outside the Galaxy is drawn as being outside it, in shape
 *      as well as in colour — grey for played, green for new, nothing
 *      else — and never claims a cluster it was never clustered into (§7);
 *   3. nothing is fetched until it is travelled to. One hop outward is one
 *      similarity lookup, which is what lets this go on indefinitely
 *      without downloading the whole of ListenBrainz (EXP-PRINCIPLE-3,
 *      EXP-REQ-13/24).
 *
 * Clicking a style's own label focuses it: its wedge claims half the
 * circle, everyone else compresses into what's left, and it pulls in more
 * of that style from two sources — the anchor's own matches that were
 * ranked but cut for space (`System.overflow`), then, since a tag rarely
 * dominates that list on its own, a second-degree cast through whatever
 * is already on screen in that style, asking what *they* are
 * close to (EXP-REQ-9a). The anchor itself never moves; only the shape of
 * the circle around it does.
 *
 * The same picture also works with nobody's listening behind it (`Discovery`
 * below). Then a genre can be at the centre too, with its artists around it,
 * and there is one rule: whatever has a name on the canvas is a place, and
 * choosing it goes there. So a style's label opens that genre, played and
 * new mean nothing, and the only mark a node carries is having been visited.
 */
import { norm, type Artist, type Cluster } from "../lib/build.ts";
import {
  allocateTagArcs,
  back,
  beginExploration,
  buildGenreSystem,
  buildSystem,
  currentAnchor,
  deadEnd,
  describeSystem,
  galaxyIndex,
  previousAnchor,
  layoutSystem,
  sortByStyle,
  travel,
  UNTAGGED,
  type ExploreNode,
  type ExploreOrigin,
  type ExploreState,
  type Point,
  type System,
  type TagArc,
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
import { genreColor, genreHue, hueOf } from "../lib/sky.ts";
import { readable } from "../lib/names.ts";
import { samePlace, type Place } from "../lib/viewstate.ts";
import { fitLabels, insideX, shorten, type LabelBox } from "../lib/labels.ts";
import { periodInfo, type Period } from "../lib/period.ts";
import { fold, wireFinder, type Suggestion } from "./finder.ts";
import { announce, listenUrl, watchUrl } from "./map.ts";
import { isNarrow, isSheet, keyIsTaken, rewriteInPlace, showCover } from "./panel.ts";

/* ─── geometry ───────────────────────────────────────────────────────── */

/** Closest a neighbour is ever drawn to the anchor, in world units. */
const INNER = 260;
/** …and the farthest. Everything in between is similarity. */
const OUTER = 800;
const ANCHOR_R = 54;
/** Starting size, before a node's listener count has loaded. */
const NODE_R = 20;
/**
 * Once a node's global listener count is known, its size moves within this
 * range — popularity, this time, rather than similarity or personal plays.
 * The top of the range stays below ANCHOR_R: the artist being explored
 * stays the biggest thing on screen no matter how famous its neighbours
 * are (review — "never bigger than the star of the system"), and the range
 * itself is wide (review — "make the differences in size bigger") so the
 * difference between a household name and a niche act actually reads.
 */
const NODE_R_MIN = 12;
const NODE_R_MAX = 50;
/**
 * Without a Galaxy the sizes run from the least to the best known artist of
 * the System itself: around a famous genre everybody is a household name, and
 * against the whole world they would all come out equally big.
 */
const LEAST_R = 16;
/** Spread over less than this many powers of ten, sizes would exaggerate. */
const LEAST_SPAN = 0.8;
/** How many artists fit around a place on a small screen. */
const FEWER_ARTISTS = 12;
/**
 * Smallest a node is ever drawn, in screen pixels. Fitting a whole System on
 * a phone would otherwise leave the lesser-known artists two pixels across.
 */
const MIN_SCREEN_R = 6;
/** Listener counts span orders of magnitude, so size follows their log. */
const LISTENERS_LOG_MIN = 2.5; // ~300 listeners
const LISTENERS_LOG_MAX = 5.5; // ~300,000 listeners
const TRANSITION_MS = 520;
/**
 * Per-node enrichment (artwork, listener counts, tags) arrives one network
 * response at a time, never together — on a real, jittery connection that
 * can spread over several seconds. Reacting to each arrival immediately
 * was restarting the whole System's transition every time, so the picture
 * never actually finished settling for as long as artists were still
 * arriving (review — "it's the way we're loading things, not the
 * animation" / "it's like it's loading 2 to 3 times"). A fixed batch
 * window still fires once per window for as long as arrivals keep
 * landing, which on a slow connection is still several visible re-settles
 * — so this is a trailing debounce instead: each arrival pushes the flush
 * another `ENRICHMENT_QUIET_MS` out, meaning a steady trickle collapses
 * into the *one* flush once it actually stops, capped by
 * `ENRICHMENT_MAX_WAIT_MS` so a connection that never goes quiet still
 * settles periodically rather than waiting forever.
 */
const ENRICHMENT_QUIET_MS = 400;
const ENRICHMENT_MAX_WAIT_MS = 1800;
/** Breathing room between adjacent style wedges, each side, in radians. */
const WEDGE_GAP = 0.05;
/**
 * How many extra artists `expandFocus` can pull in for an opened tag. Once
 * open, that style has the whole circle to itself rather than half of it
 * (review — "open it fully... only show that style... bring more artists
 * in"), so this is well past a normal System's own neighbour cap.
 */
const FOCUS_LIMIT = 40;
const UNCLUSTERED = "#6d6a62";
/** The one colour "new to you" gets — a border and a small top-right badge. */
const GREEN = "#5fa877";
/** Every node, when there is no played and new to tell apart. */
const PLAIN = "rgba(236, 233, 225, 0.62)";
const greenA = (a: number) => `rgba(95, 168, 119, ${a})`;

const $ = <T extends HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

const clamp = (v: number, lo: number, hi: number) =>
  v < lo ? lo : v > hi ? hi : v;

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

const plural = (n: number, one: string, many = one + "s") =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** One tag label, about to be placed around the outer edge of its wedge. */
interface TagLabel {
  tag: string;
  lines: string[];
  hue: number;
  angle: number;
  /** Half of how much arc, in radians at its drawing radius, the widest line needs. */
  halfWidth: number;
  /** Fading in (new tag) or out (a tag that just left the System). */
  alpha: number;
}

/** One style wedge as it should actually be drawn this frame. */
interface WedgeVisual {
  tag: string;
  start: number;
  end: number;
  alpha: number;
}

/**
 * Nudge tag labels apart along the ring they share, so two wedges whose
 * angular ranges sit close together — or overlap outright — don't print
 * their names on top of each other (review — "hard to see... particularly
 * when slices overlap"). Angle only: a label always stays on the outer
 * ring its wedge lives on, just not exactly at the mid-angle when a
 * neighbour needs the room.
 */
function resolveLabelOverlap(labels: TagLabel[]) {
  const gap = 0.035;
  for (let pass = 0; pass < 30; pass++) {
    let moved = false;
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        const a = labels[i];
        const b = labels[j];
        let diff = b.angle - a.angle;
        while (diff <= -Math.PI) diff += Math.PI * 2;
        while (diff > Math.PI) diff -= Math.PI * 2;
        const needed = a.halfWidth + b.halfWidth + gap;
        if (Math.abs(diff) >= needed) continue;
        const push = (needed - Math.abs(diff)) / 2;
        const sign = diff >= 0 ? 1 : -1;
        a.angle -= sign * push;
        b.angle += sign * push;
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/**
 * Inset a wedge's fill a little from its allocated edges, so adjacent
 * slices show a visible gap instead of touching seam-to-seam. Clamped to a
 * fraction of the wedge's own width so a tag with a thin allocation never
 * gets inset past itself.
 */
function shrinkForGap(start: number, end: number): [number, number] {
  const inset = Math.min(WEDGE_GAP, (end - start) * 0.2);
  return [start + inset, end - inset];
}

const TAG_FONT = `500 11px "IBM Plex Sans", system-ui, sans-serif`;
/** Radial gap between wrapped lines of a tag label. */
const ARC_LINE_GAP = 15;

/**
 * Split a tag's name into at most two lines that each fit within
 * `maxAngle` radians at `radius`, so a long tag never runs past its own
 * neighbours (review — "make sure it's not too long — wrap around").
 * Most tags are one or two words and never wrap at all.
 */
function wrapArcText(
  ctx: CanvasRenderingContext2D,
  text: string,
  radius: number,
  maxAngle: number,
): string[] {
  const maxWidth = maxAngle * radius;
  if (ctx.measureText(text).width <= maxWidth) return [text];
  const words = text.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const attempt = current ? `${current} ${word}` : word;
    if (current && ctx.measureText(attempt).width > maxWidth) {
      lines.push(current);
      current = word;
    } else {
      current = attempt;
    }
  }
  if (current) lines.push(current);
  if (lines.length > 2) {
    lines.length = 2;
    lines[1] = lines[1].trimEnd() + "…";
  }
  return lines;
}

/**
 * A tag's name, following the curve of its own wedge rather than sitting
 * on top of it as a flat sticker (review — "wrap the text around the
 * radius of the section"). Text is walked outward from `midAngle`
 * character by character; on the lower half of the circle both the walk
 * direction and each glyph's own rotation flip, so the label still reads
 * left-to-right and right-side up no matter where around the System it
 * ends up.
 */
function drawArcText(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  lines: string[],
  midAngle: number,
  baseRadius: number,
  hue: number,
  active = false,
) {
  ctx.font = active ? `700 11px "IBM Plex Sans", system-ui, sans-serif` : TAG_FONT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const flip = Math.sin(midAngle) > 0;
  const sweep = flip ? -1 : 1;
  const rotSign = flip ? -1 : 1;

  lines.forEach((line, li) => {
    // A second line has to land on the side of the first that still reads
    // top-to-bottom on screen — outward for a label on the bottom half,
    // inward for one on the top half, since "inward" and "outward" swap
    // which one means "further down the page" between the two halves.
    const radius = baseRadius + li * ARC_LINE_GAP * (flip ? 1 : -1);
    const chars = [...line];
    const widths = chars.map((c) => ctx.measureText(c).width);
    const totalAngle = widths.reduce((sum, w) => sum + w, 0) / radius;
    let angle = midAngle - sweep * (totalAngle / 2);
    for (let i = 0; i < chars.length; i++) {
      const half = widths[i] / radius / 2;
      angle += sweep * half;
      ctx.save();
      ctx.translate(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
      ctx.rotate(angle + (rotSign * Math.PI) / 2);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "rgba(20, 20, 19, 0.85)";
      ctx.strokeText(chars[i], 0, 0);
      ctx.fillStyle = active
        ? `hsla(${hue}, 75%, 90%, 1)`
        : `hsla(${hue}, 70%, 82%, 0.95)`;
      ctx.fillText(chars[i], 0, 0);
      ctx.restore();
      angle += sweep * half;
    }
  });
}

function sizeForListeners(n: number): number {
  const t = clamp(
    (Math.log10(n + 1) - LISTENERS_LOG_MIN) / (LISTENERS_LOG_MAX - LISTENERS_LOG_MIN),
    0,
    1,
  );
  return NODE_R_MIN + (NODE_R_MAX - NODE_R_MIN) * t;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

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
    color: "#a8a59b",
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
  /** Whose Galaxy this started from. */
  title: string;
  period: Period;
  /** Where this exploration began — what `Return to Galaxy` goes back to. */
  origin: ExploreOrigin;
  /** Where to open first. Only a `discovery` can start at a genre. */
  anchor: Place;
  /**
   * Where that artist's bubble sat on the Galaxy map, in stage pixels, so
   * the anchor can fly in from there instead of just appearing at the
   * centre (review — "the clicked bubble becomes the anchor"). Absent when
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

/** One node as it is currently being drawn. */
interface Placed {
  node: ExploreNode;
  x: number;
  y: number;
  r: number;
  /** Where it is coming from, for the recentring transition (EXP-REQ-15). */
  fromX: number;
  fromY: number;
  /** True when it was not on screen a moment ago, so it fades in. */
  fresh: boolean;
}

export function startExplorer(host: ExplorerHost): Explorer {
  const { stage } = host;
  const canvas = $<HTMLCanvasElement>("explore-canvas");
  const shell = $<HTMLDivElement>("explore");
  const trailBar = $<HTMLElement>("explore-trail");
  const statusLine = $<HTMLParagraphElement>("explore-status");
  const periodLine = $<HTMLParagraphElement>("explore-period");
  const panel = $<HTMLElement>("explore-detail");
  const backBtn = $<HTMLButtonElement>("explore-back");
  const exitBtn = $<HTMLButtonElement>("explore-exit");
  const infoBtn = $<HTMLButtonElement>("explore-info");
  const statusBox = $<HTMLDivElement>("explore-status-box");
  const retryBtn = $<HTMLButtonElement>("explore-retry");
  const bar = shell?.querySelector<HTMLElement>(".explore__bar") ?? null;
  const tip = $<HTMLDivElement>("tip");
  // The detail panel is opt-in now (review — "remove the side page that is
  // always showing"): closed until asked for, reachable by keyboard either
  // way (§21) through this toggle.
  let panelOpen = false;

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
  const tagHue = discovery ? genreHue : hueOf;
  /** True when the only way out of this System is the way in (§22). */
  let stuck = false;
  let placed: Placed[] = [];
  let anchorPlaced: Placed | null = null;
  /**
   * World position of `host.entryFrom`, consumed the one time the very
   * first System appears — that's what lets the anchor fly in from the
   * bubble that was actually clicked, the same way it already slides from
   * a neighbour's position on every later hop (`show`'s own `anchorFrom`).
   */
  let initialAnchorFrom: Point | null = null;
  /** Batches size changes from `applyListeners` into one `settleFrom` call. */
  let resettleTimer = 0;
  let resettleDeadline = 0;
  let resettleFrom: Point[] | null = null;
  /** Batches tag confirmations from `applyTag` into one `place` call. */
  let relayoutTimer = 0;
  let relayoutDeadline = 0;
  /**
   * This System's style wedges — the fixed allocation `layoutSystem` placed
   * the nodes into, not anything derived from where they've since drifted.
   * Two tags' shares of the circle never touch (`allocateTagArcs` hands out
   * a strict partition), so however far real-time overlap resolution nudges
   * a node around, the backgrounds drawn from this can never overlap
   * (review — "slices overlap with the others").
   */
  let tagArcs: TagArc[] = [];
  /** The wedges as they were a moment ago, so a change animates in angle-space (paired with `transition`) instead of popping straight to its new shape. */
  let fromTagArcs = new Map<string, TagArc>();
  let hovered: Placed | null = null;
  let highlighted: Placed | null = null;
  /** The style whose label the pointer is over. */
  let hoveredTag: string | null = null;
  /** The genre at the centre, when it isn't an artist. */
  let currentGenre: Genre | null = null;
  /** Every style of the artist at the centre, for the panel to offer. */
  let anchorStyles: string[] = [];
  /** The artist being travelled to, by normalised name. */
  let awaited = "";
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  /** Bumped when a System appears; enrichment meant for an old one is dropped. */
  let hop = 0;
  /** Bumped on every request to go somewhere; only the latest may arrive. */
  let request = 0;
  /**
   * A style claiming most of the circle (EXP-REQ-10a), or null. Reset on
   * every hop — focus belongs to the System it was set in, not the trail.
   */
  let focusedTag: string | null = null;
  /**
   * Extra artists pulled in from `system.overflow` because they share the
   * focused tag (review — "more artists of that tag are shown"). Cleared
   * whenever focus changes or clears, so at most one tag's expansion is
   * ever showing.
   */
  let expansion: ExploreNode[] = [];
  /** Where the names are, for the same. */
  let nameHits: (LabelBox & { of?: Placed })[] = [];
  /** Where each tag's label currently is, for hit-testing a click on one. */
  let labelHits: { tag: string; angle: number; halfWidth: number; radius: number }[] = [];

  const images = new Map<string, HTMLImageElement>();

  if (shell) shell.hidden = false;
  if (canvas) canvas.hidden = false;
  if (periodLine) {
    // §18 — which Galaxy "beyond your Galaxy" is measured against stays on
    // screen, because a 7-day Galaxy and an all-time one disagree about it.
    periodLine.textContent = discovery ? "" : `${host.title} · ${periodInfo(host.period).label}`;
  }

  const ctx = canvas ? canvas.getContext("2d", { alpha: false }) : null;

  /* ── viewport ─────────────────────────────────────────────────────── */

  let width = 0;
  let height = 0;
  let dpr = 1;
  const view = { cx: 0, cy: 0, scale: 1 };
  let fitScale = 1;

  const toScreenX = (x: number) => (x - view.cx) * view.scale + width / 2;
  const toScreenY = (y: number) => (y - view.cy) * view.scale + height / 2;
  const toWorldX = (sx: number) => (sx - width / 2) / view.scale + view.cx;
  const toWorldY = (sy: number) => (sy - height / 2) / view.scale + view.cy;

  /** Whether the panel lies along the bottom rather than down the side. */
  const sheet = () => (discovery ? isSheet() : isNarrow());
  let wasSheet = sheet();

  function resize() {
    if (!canvas || !ctx) return;
    if (discovery && sheet() !== wasSheet) {
      // The panel is a sheet on one side of this and a column on the other.
      wasSheet = sheet();
      openPanel(!wasSheet);
      renderPanel();
    }
    const rect = stage.getBoundingClientRect();
    // Capped well below the map's own 2 — every wedge, label and node here
    // redraws from scratch on *every* frame of *every* transition, several
    // seconds after a hop as enrichment trickles in, not just on demand
    // like the map's; at a HiDPI 2x backing store that is 4x the pixels of
    // a 1x screen to rasterise per frame, and on real hardware that is
    // exactly the dropped-frames-mid-slide review report. 1.5x keeps most
    // of the sharpness a retina display buys and cuts that cost by ~44%.
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    width = Math.max(rect.width, 1);
    height = Math.max(rect.height, 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    recentre();
    // Setting its size emptied the canvas, so don't leave it so for a frame.
    render();
  }

  /** The view is still the one that shows the whole System. */
  let framed = true;

  /**
   * Fit the System into what the bar and the panel leave free. Once the
   * visitor has zoomed or dragged, the zoom is theirs and only `force` (a
   * hop to another artist) moves the middle back.
   */
  function recentre(force = false) {
    // The panel hangs below the bar, which wraps when there is little room.
    const barHeight = bar?.offsetHeight;
    if (barHeight) stage.style.setProperty("--explore-bar", `${barHeight}px`);
    const top = bar
      ? bar.getBoundingClientRect().bottom - stage.getBoundingClientRect().top + 10
      : 0;
    const free = { top, right: width, bottom: height };
    if (peeking() && panel) free.bottom = height - panel.offsetHeight - 14;
    else if (panelOpen && panel) {
      if (sheet()) free.bottom = height * 0.54;
      else free.right = width - panelWidth() - 16;
    }
    // Room for the second line of a style's name, which hangs outward here.
    if (discovery) free.bottom -= ARC_LINE_GAP;
    const w = Math.max(free.right, 80);
    const h = Math.max(free.bottom - free.top, 80);
    fitScale = Math.min(w, h) / ((OUTER + NODE_R_MAX + 84) * 2);
    if (framed) view.scale = fitScale;
    if (framed || force) {
      view.cx = (width / 2 - w / 2) / view.scale;
      view.cy = (height / 2 - (free.top + h / 2)) / view.scale;
    }
    draw();
  }

  /** Also before there is anything in it, so that the middle stays put. */
  function panelWidth() {
    if (!panel) return 0;
    const { hidden } = panel;
    panel.hidden = false;
    const wide = panel.offsetWidth;
    panel.hidden = hidden;
    return wide;
  }

  /* ── the frame loop ───────────────────────────────────────────────── */

  let dirty = true;
  let rafId = 0;
  let transitionFrom = 0;
  let transition = 1;

  /**
   * Where a node visually is right now, whether or not a transition is
   * still in flight — the only correct place for a *new* transition to
   * continue from. Restarting from the stale, already-reached `x/y`
   * instead (as `place`/`settleFrom` used to) snapped every node back to
   * its last target before re-easing from there, which reads as a visible
   * stutter each time a hop or a piece of enrichment retriggers a
   * transition (review — "it's the way we're loading things, not the
   * animation").
   */
  function currentPos(p: Placed): Point {
    const t = easeOut(clamp((performance.now() - transitionFrom) / TRANSITION_MS, 0, 1));
    return { x: p.fromX + (p.x - p.fromX) * t, y: p.fromY + (p.y - p.fromY) * t };
  }

  function draw() {
    dirty = true;
    if (!rafId) rafId = requestAnimationFrame(frame);
  }

  function frame(now: number) {
    rafId = 0;
    if (dead || !ctx) return;
    if (transition < 1) {
      transition = clamp((now - transitionFrom) / TRANSITION_MS, 0, 1);
      dirty = true;
    }
    if (!dirty) return;
    dirty = false;
    render();
    if (transition < 1) rafId = requestAnimationFrame(frame);
  }

  function render() {
    if (!ctx) return;
    ctx.fillStyle = "#141413";
    ctx.fillRect(0, 0, width, height);
    if (!anchorPlaced) return;

    const t = easeOut(transition);
    const at = (p: Placed) => ({
      x: p.fromX + (p.x - p.fromX) * t,
      y: p.fromY + (p.y - p.fromY) * t,
    });

    const centre = at(anchorPlaced);
    const cx = toScreenX(centre.x);
    const cy = toScreenY(centre.y);

    // Style regions: a subtle wedge behind the System for every tag that's
    // in it, like a slice of the sky this System's style occupies (review —
    // "mark the grouping by tag with a background colour... like a pizza
    // slice"). Angle alone carries this (EXP-REQ-10a); radius stays
    // reserved for similarity.
    //
    // Wedges come from `tagArcs` — the same fixed partition `layoutSystem`
    // placed the nodes into — not from the nodes' own live angles. Two
    // tags' shares of the circle never touch, so however far real-time
    // overlap resolution nudges a node around, the backgrounds themselves
    // can never overlap (review — "slices overlap with the others"). A
    // wedge that appears, disappears or resizes between layouts animates
    // in angle-space, in step with the nodes' own transition.
    const wedgeOuter = (OUTER + NODE_R_MAX + 70) * view.scale;
    // Past the outermost orbit, so a style's name is never under a node.
    const labelRadius = wedgeOuter * 0.965;
    ctx.font = TAG_FONT;
    const labels: TagLabel[] = [];
    for (const w of currentWedges(t)) {
      const [fillStart, fillEnd] = shrinkForGap(w.start, w.end);
      const hue = tagHue(w.tag);
      const active = w.tag === focusedTag || w.tag === hoveredTag;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, wedgeOuter, fillStart, fillEnd);
      ctx.closePath();
      ctx.fillStyle = `hsla(${hue}, 50%, 60%, ${(active ? 0.24 : 0.13) * w.alpha})`;
      ctx.fill();

      // Never wider than the wedge itself, with a floor so a razor-thin
      // slice still gets a readable line to wrap onto.
      // The arrow never ends up alone on a line.
      const text = discovery ? `${w.tag}\u00a0›` : w.tag;
      const lines = wrapArcText(ctx, text, labelRadius, Math.max(fillEnd - fillStart, 0.4));
      const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
      labels.push({
        tag: w.tag,
        lines,
        hue,
        angle: (fillStart + fillEnd) / 2,
        halfWidth: (widest / 2 + 8) / labelRadius,
        alpha: w.alpha,
      });
    }
    resolveLabelOverlap(labels);
    // World units, so a click can be hit-tested the same way node clicks
    // already are, regardless of the current pan/zoom (the anchor always
    // sits at the world origin).
    labelHits = labels.map((l) => ({
      tag: l.tag,
      angle: l.angle,
      halfWidth: l.halfWidth,
      radius: labelRadius / view.scale,
    }));
    for (const l of labels) {
      // A label mid-fade is still a full per-character draw for something
      // essentially invisible — skip it outright once there's nothing left
      // to see (review — "frames dropping mid-slide").
      if (l.alpha < 0.02) continue;
      const active = l.tag === focusedTag || l.tag === hoveredTag;
      ctx.globalAlpha = l.alpha;
      drawArcText(ctx, cx, cy, l.lines, l.angle, labelRadius, l.hue, active);
    }
    ctx.globalAlpha = 1;

    // Orbits, not spokes: distance from the anchor is still similarity to
    // it (EXP-REQ-10), drawn as the ring a node travels rather than a line
    // pointing at it (review — "orbit circles around the star"). Just two
    // colours, matching the node on the ring: grey for the Galaxy, green
    // for anything new.
    if (discovery) {
      // The scale rather than everybody's own ring: sixteen evenly spread
      // artists would make a gramophone record of it.
      for (const radius of [INNER, (INNER + OUTER) / 2, OUTER]) {
        ctx.beginPath();
        ctx.strokeStyle = "rgba(236, 233, 225, 0.12)";
        ctx.lineWidth = 1;
        ctx.arc(cx, cy, radius * view.scale, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    for (const p of placed) {
      if (discovery && !isMarked(p)) continue;
      const q = at(p);
      const radius = Math.hypot(q.x - centre.x, q.y - centre.y) * view.scale;
      if (radius < 1) continue;
      const focusOn = isMarked(p);
      const known = p.node.status === "galaxy";
      const alpha = (focusOn ? 0.55 : known ? 0.14 : 0.18) * (p.fresh ? t : 1);
      ctx.beginPath();
      ctx.strokeStyle = known || discovery ? `rgba(236, 233, 225, ${alpha})` : greenA(alpha);
      ctx.lineWidth = focusOn ? 1.6 : 1;
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    names.length = 0;
    for (const p of placed) drawNode(p, at(p), p.fresh ? t : 1);
    drawNode(anchorPlaced, centre, 1, true);

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    // Styles are written first and stay where they are, so an artist's name
    // gives way to them.
    const taken = labels.filter((l) => l.alpha >= 0.02).flatMap((l) => arcBoxes(l, cx, cy, labelRadius));
    // In a tight wheel, a name on somebody else's face reads as theirs.
    const roomy = 2 * wedgeOuter > 340;
    let written: Name[];
    if (!discovery) written = fitLabels([...taken, ...names]);
    else {
      // Preferably not over somebody's face either, but better there than
      // nowhere.
      const clear = fitLabels([...taken, ...placed.map((p) => discBox(at(p), p.r)), ...names]);
      written = fitLabels([
        ...taken,
        ...clear.filter((l) => l.text).map((l) => ({ ...l, elsewhere: undefined, priority: 2 })),
        ...(roomy ? names.filter((n) => !clear.includes(n)) : []),
      ]);
    }
    written = written.filter((l) => l.text);
    nameHits = written;
    for (const { of, side, always } of written) {
      if (of && side !== undefined && !always) sides.set(of.node, side);
    }
    for (const label of written) {
      ctx.globalAlpha = label.alpha;
      ctx.font = label.font;
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(20, 20, 19, 0.85)";
      ctx.strokeText(label.text, label.x, label.y);
      ctx.fillStyle = label.always ? "#ece9e1" : "rgba(236, 233, 225, 0.92)";
      ctx.fillText(label.text, label.x, label.y);
    }
    ctx.globalAlpha = 1;
  }

  /** The room a node takes, for names to keep out of. */
  function discBox(pos: Point, radius: number): Name {
    const r = Math.max(radius * view.scale, MIN_SCREEN_R);
    // A little less than all of it: a disc has no corners.
    return {
      text: "", font: "", alpha: 0,
      x: toScreenX(pos.x), y: toScreenY(pos.y) - r * 0.85,
      width: r * 1.7, height: r * 1.7,
      priority: 2,
    };
  }

  /** Pointed at, or the next stop while it is on its way. */
  const isMarked = (p: Placed) =>
    p === hovered || p === highlighted || (awaited !== "" && norm(p.node.name) === awaited);

  /** The room a curved style label takes, as a row of small boxes. */
  function arcBoxes(l: TagLabel, cx: number, cy: number, radius: number): Name[] {
    const steps = Math.max(2, Math.ceil((l.halfWidth * 2 * radius) / 16));
    const deep = l.lines.length * ARC_LINE_GAP;
    // A second line goes inward above the centre, and outward below it.
    const r = radius + ((l.lines.length - 1) * ARC_LINE_GAP * (Math.sin(l.angle) > 0 ? 1 : -1)) / 2;
    return Array.from({ length: steps + 1 }, (_, i) => {
      const angle = l.angle + l.halfWidth * ((2 * i) / steps - 1);
      return {
        text: "", font: "", alpha: 0,
        x: cx + Math.cos(angle) * r,
        y: cy + Math.sin(angle) * r - deep / 2,
        width: deep, height: deep,
        priority: 2,
      };
    });
  }

  type Name = LabelBox & {
    text: string;
    font: string;
    alpha: number;
    of?: Placed;
    /** Which side of its node: below, above, right or left. */
    side?: number;
  };
  /** The side each name was last written on. */
  const sides = new WeakMap<ExploreNode, number>();
  /** Names waiting to be written, once every node has been drawn. */
  const names: Name[] = [];

  /** Where the bitmap of an artist is kept: two can share a name. */
  const imageKey = (node: ExploreNode) => node.id ?? norm(node.name);

  function drawNode(
    p: Placed,
    pos: { x: number; y: number },
    alpha: number,
    isAnchor = false,
  ) {
    if (!ctx) return;
    const r = Math.max(p.r * view.scale, MIN_SCREEN_R);
    const sx = toScreenX(pos.x);
    const sy = toScreenY(pos.y);
    const emphasised = isAnchor || isMarked(p);
    // §7 / §21 — only two categories now (review): grey for an artist this
    // listener has already played, green — a border and a small top-right
    // badge, never colour alone — for anything new.
    const known = p.node.status === "galaxy";
    // With nobody's listening behind it, the colour is that of the slice.
    const colour = !discovery
      ? known ? UNCLUSTERED : GREEN
      : isAnchor || !p.node.tag ? PLAIN : `hsl(${tagHue(p.node.tag)}, 72%, 64%)`;

    ctx.globalAlpha = alpha;
    if (isAnchor && currentGenre) {
      // Not somebody, so not a disc with a face on it: a ring with a core.
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = "#141413";
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = genreColor(currentGenre);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sx, sy, r * 0.5, 0, Math.PI * 2);
      ctx.fillStyle = genreColor(currentGenre);
      ctx.fill();
      name(p, sx, sy, r, alpha, true, true);
      return;
    }
    const img = images.get(imageKey(p.node));
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    if (img) {
      ctx.save();
      ctx.clip();
      ctx.drawImage(img, sx - r, sy - r, r * 2, r * 2);
      if (!discovery) {
        ctx.globalAlpha = alpha * (known ? 0.42 : 0.32);
        ctx.fillStyle = known ? colour : "#1a1a18";
        ctx.fillRect(sx - r, sy - r, r * 2, r * 2);
      }
      ctx.restore();
      ctx.globalAlpha = alpha;
    } else {
      ctx.fillStyle = known || (discovery && !isAnchor) ? colour : discovery ? "#3f3e3a" : "rgba(236, 233, 225, 0.08)";
      ctx.globalAlpha = alpha * (known ? 0.5 : 1);
      ctx.fill();
      ctx.globalAlpha = alpha;
    }

    ctx.lineWidth = emphasised ? 2.6 : discovery ? 2.2 : 1.4;
    ctx.strokeStyle = emphasised ? "#ece9e1" : colour;
    ctx.stroke();

    if (discovery) {
      if (p.node.status === "explored" && !isAnchor) {
        // A second ring, so that it reads without its colour as well.
        ctx.beginPath();
        ctx.arc(sx, sy, r + 4, 0, Math.PI * 2);
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = "#e3b23c";
        ctx.stroke();
      }
    } else if (!known) {
      // The badge is the one thing that has to survive without colour:
      // a plain cross reads on any screen, colourblind or not.
      const bx = sx + r * Math.SQRT1_2;
      const by = sy - r * Math.SQRT1_2;
      const br = Math.max(r * 0.3, 6);
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fillStyle = GREEN;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = "#141413";
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(bx - br * 0.5, by);
      ctx.lineTo(bx + br * 0.5, by);
      ctx.moveTo(bx, by - br * 0.5);
      ctx.lineTo(bx, by + br * 0.5);
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = "#141413";
      ctx.stroke();
    }

    name(p, sx, sy, r, alpha, isAnchor, emphasised);
  }

  /** Put a node's name down for writing, under it. */
  function name(
    p: Placed,
    sx: number,
    sy: number,
    r: number,
    alpha: number,
    isAnchor: boolean,
    emphasised: boolean,
  ) {
    if (!ctx) return;
    const size = isAnchor ? 15 : clamp(r * 0.42, 11, 14);
    const font = `${emphasised ? 500 : 400} ${size.toFixed(1)}px "IBM Plex Sans", system-ui, sans-serif`;
    const full = shown(p.node.name);
    const text = emphasised && width > 800 ? full : shorten(full);
    ctx.font = font;
    const wide = ctx.measureText(text).width;
    // Below the node, and where there is no room above it or beside it.
    const x = insideX(sx, wide, width);
    const spots = [
      { side: 0, x, y: sy + r + 6 },
      { side: 1, x, y: sy - r - 6 - size * 1.2 },
      ...[1, -1].map((to) => ({
        side: to > 0 ? 2 : 3,
        x: sx + to * (r + 6 + wide / 2),
        y: sy - size * 0.6,
      })),
    ];
    // A name that is pointed at stays where it was: one that jumped aside
    // would leave the pointer, and the click, on nothing.
    const [first, ...elsewhere] = !emphasised || isAnchor
      ? spots
      : [spots[sides.get(p.node) ?? 0]];
    names.push({
      of: p,
      text,
      font,
      alpha,
      ...first,
      width: wide,
      height: size * 1.2,
      elsewhere: isAnchor
        ? undefined
        : elsewhere.filter(
            (spot) => spot.side === 1 || (discovery && spot.x === insideX(spot.x, wide, width)),
          ),
      // Where names compete for room, the closest match keeps its own.
      priority: p.node.match ?? 0,
      always: emphasised,
    });
  }

  /* ── pointer ──────────────────────────────────────────────────────── */

  function hit(sx: number, sy: number): Placed | null {
    const wx = toWorldX(sx);
    const wy = toWorldY(sy);
    // A finger covers more than a pointer does, so the nearest node wins.
    const reach = (coarse ? 22 : 12) / view.scale;
    let best: Placed | null = null;
    let nearest = Infinity;
    for (const p of placed) {
      const d = Math.hypot(wx - p.x, wy - p.y);
      if (d > Math.max(p.r, reach) || d >= nearest) continue;
      best = p;
      nearest = d;
    }
    if (best && nearest <= best.r) return best;
    // A name belongs to its node, also where it runs past somebody else's.
    const named = nameHits.find(
      (n) =>
        n.of && n.of !== anchorPlaced &&
        Math.abs(sx - n.x) <= n.width / 2 + 3 && sy >= n.y - 4 && sy <= n.y + n.height + 4,
    );
    return named?.of && placed.includes(named.of) ? named.of : best;
  }

  /** Which tag label, if any, a point falls near — the anchor is always
   * the world origin, so this is the same angle/radius test as `hit`. */
  function hitLabel(sx: number, sy: number): string | null {
    const wx = toWorldX(sx);
    const wy = toWorldY(sy);
    const angle = Math.atan2(wy, wx);
    const radius = Math.hypot(wx, wy);
    for (const l of labelHits) {
      if (Math.abs(radius - l.radius) > 26 / view.scale) continue;
      let diff = angle - l.angle;
      while (diff <= -Math.PI) diff += Math.PI * 2;
      while (diff > Math.PI) diff -= Math.PI * 2;
      if (Math.abs(diff) <= l.halfWidth + 0.02) return l.tag;
    }
    return null;
  }

  if (canvas) {
    const pointers = new Map<number, Point>();
    let panning = false;
    let movedBy = 0;
    let last = { x: 0, y: 0 };
    let pinchDistance = 0;
    const local = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      const p = local(e);
      pointers.set(e.pointerId, p);
      if (pointers.size === 1) {
        panning = true;
        movedBy = 0;
        last = p;
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
        last = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        // Whatever these fingers do next, it isn't a tap.
        movedBy = Infinity;
      }
    }, { signal });

    canvas.addEventListener("pointermove", (e) => {
      const p = local(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
      if (panning && (e.buttons || e.pointerType !== "mouse")) {
        const two = pointers.size === 2 ? [...pointers.values()] : null;
        const at = two
          ? { x: (two[0].x + two[1].x) / 2, y: (two[0].y + two[1].y) / 2 }
          : p;
        const dx = at.x - last.x;
        const dy = at.y - last.y;
        movedBy += Math.abs(dx) + Math.abs(dy);
        // A tap's own wobble doesn't count as taking the view over.
        if (movedBy >= 6) framed = false;
        view.cx -= dx / view.scale;
        view.cy -= dy / view.scale;
        last = at;
        if (two) {
          const d = Math.hypot(two[0].x - two[1].x, two[0].y - two[1].y);
          if (pinchDistance > 0 && d > 0) zoomAbout(at.x, at.y, d / pinchDistance);
          pinchDistance = d;
        }
        draw();
        return;
      }
      if (e.pointerType !== "mouse") return;
      const over = hit(p.x, p.y);
      setHover(over, e.clientX, e.clientY, over ? null : hitLabel(p.x, p.y));
    }, { signal });

    /** One finger fewer. True while another is still dragging. */
    const lift = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      pinchDistance = 0;
      const rest = [...pointers.values()][0];
      if (rest) last = rest;
      else panning = false;
      return Boolean(rest);
    };

    const end = (e: PointerEvent) => {
      const p = local(e);
      const wasPanning = panning;
      if (lift(e)) return;
      if (!wasPanning || movedBy >= 6 || e.type !== "pointerup") return;
      const target = hit(p.x, p.y);
      // §10 — choosing another artist is what travelling *is*.
      if (target) {
        goTo(placeOf(target.node));
        return;
      }
      const tag = hitLabel(p.x, p.y);
      if (tag && discovery) goTo({ kind: "genre", name: tag });
      else if (tag) setFocus(tag);
    };
    canvas.addEventListener("pointerup", end, { signal });
    canvas.addEventListener("pointercancel", lift, { signal });
    canvas.addEventListener("pointerleave", () => setHover(null), { signal });

    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      zoomAbout(
        e.clientX - rect.left,
        e.clientY - rect.top,
        Math.exp(-clamp(e.deltaY, -60, 60) * 0.0032),
      );
    }, { passive: false, signal });
  }

  function zoomAbout(sx: number, sy: number, factor: number) {
    framed = false;
    const wx = toWorldX(sx);
    const wy = toWorldY(sy);
    view.scale = clamp(view.scale * factor, fitScale * 0.4, fitScale * 6);
    view.cx = wx - (sx - width / 2) / view.scale;
    view.cy = wy - (sy - height / 2) / view.scale;
    draw();
  }

  /** Zoom about the anchor, which is what the buttons and keys are for. */
  const zoomBy = (factor: number) => zoomAbout(toScreenX(0), toScreenY(0), factor);

  function setHover(
    p: Placed | null,
    clientX = 0,
    clientY = 0,
    tag: string | null = null,
  ) {
    if (p !== hovered || tag !== hoveredTag) {
      hovered = p;
      hoveredTag = tag;
      if (canvas) canvas.style.cursor = p || tag ? "pointer" : "grab";
      draw();
    }
    if (!tip) return;
    if (!p && !(tag && discovery)) {
      tip.hidden = true;
      return;
    }
    tip.hidden = false;
    tip.textContent = p
      ? [shown(p.node.name), statusWord(p.node), matchOf(p.node)].filter(Boolean).join(" · ")
      : `Open ${tag}`;
    const rect = stage.getBoundingClientRect();
    tip.style.transform = `translate(${clamp(
      clientX - rect.left + 14,
      8,
      rect.width - tip.offsetWidth - 8,
    )}px, ${clamp(
      clientY - rect.top + 24,
      8,
      rect.height - tip.offsetHeight - 8,
    )}px)`;
  }

  const statusWord = (node: ExploreNode) =>
    discovery
      ? node.status === "explored" ? "visited" : ""
      : node.status === "galaxy" ? "already played" : "new to you";

  /** Around a genre, closeness is an order and not a share of anything. */
  const matchOf = (node: ExploreNode) =>
    node.match && !currentGenre ? `${Math.round(node.match * 100)}% match` : "";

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
    if (!system) renderTrail();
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
    awaited = genre ? "" : norm(place.name);
    draw();
    const fail = (message: string, again: boolean) => {
      underway = false;
      awaited = "";
      if (!system) {
        stranded = true;
        // There is nothing to try again and nothing to look at.
        if (!again) {
          window.clearTimeout(slowTimer);
          about.onUnknown(message);
          return;
        }
      }
      draw();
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
      anchorPlaced = starAt({ name: anchorName, image: "", status: "frontier" }, initialAnchorFrom);
      initialAnchorFrom = null;
      transition = reducedMotion() ? 1 : 0;
      transitionFrom = performance.now();
      renderTrail();
      draw();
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
    awaited = "";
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

  const starAt = (node: ExploreNode, from: Point | null): Placed => ({
    node,
    x: 0,
    y: 0,
    r: ANCHOR_R,
    // The one that was chosen visibly moves to the middle — that is what
    // says "you are now here" (EXP-REQ-15).
    fromX: from?.x ?? 0,
    fromY: from?.y ?? 0,
    fresh: false,
  });

  /**
   * Every node currently on screen besides the anchor. Ordinarily the
   * System's own neighbours; focusing a tag instead opens onto *only* that
   * style (review — "open it fully and only show that style"), so the rest
   * of the neighbours drop out and the tag's own pulled-in artists
   * (`expansion`) — which is always for the currently focused tag, however
   * their own tag lookup is still pending — fill the space they leave.
   */
  const currentNodes = () => {
    if (!system) return [];
    const neighbours = focusedTag
      ? system.neighbours.filter((n) => n.tag === focusedTag)
      : system.neighbours;
    return [...neighbours, ...expansion];
  };

  /**
   * (Re)lay out a given set of neighbour nodes, carrying over the size and
   * position of any that were already on screen — a hop, a tag arriving
   * late, or a focus change are all just "the node set or the layout
   * inputs changed", so they all go through here.
   */
  function place(nodes: ExploreNode[]) {
    // Whatever a pending batched settle/relayout was waiting to apply to
    // `placed` no longer matches it once this runs — it would otherwise
    // fire later against an array it was never snapshotted from.
    clearTimeout(resettleTimer);
    resettleTimer = 0;
    resettleFrom = null;
    clearTimeout(relayoutTimer);
    relayoutTimer = 0;

    const prevByName = new Map(placed.map((p) => [norm(p.node.name), p]));
    // A focused tag owns the whole circle, not just its own members' real
    // tags — an artist pulled in by second-degree similarity can resolve to
    // a *different* leading tag once its own lookup lands, and that must
    // not grow a second wedge to click into (review — "close it instead of
    // clicking on another"). So every node counts as the focused tag for
    // layout purposes here, whatever `node.tag` actually says; `nodes`
    // itself (used below for the real `placed` entries) is untouched.
    const openTag = focusedTag;
    const layoutNodes = openTag ? nodes.map((n) => ({ ...n, tag: openTag })) : nodes;
    const points = layoutSystem(layoutNodes, { inner: INNER, outer: OUTER });

    // Same partition `layoutSystem` used internally to place the points
    // above, kept here so the wedges drawn behind them can match exactly
    // instead of being re-derived from wherever the nodes end up. Snapshots
    // where each wedge *currently* is, mid-transition or not — the same
    // reason `currentPos` exists for nodes: using the stale, already-final
    // `tagArcs` here instead snapped every wedge back to its last target
    // before re-easing from there, every time a hop or a piece of
    // enrichment retriggered a layout while a wedge was still moving.
    fromTagArcs = currentTagArcs();
    const counts = new Map<string, number>();
    for (const node of layoutNodes) {
      const key = node.tag ?? UNTAGGED;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    tagArcs = allocateTagArcs(counts, null);

    placed = nodes.map((node, i) => {
      const prev = prevByName.get(norm(node.name));
      const prevNow = prev ? currentPos(prev) : null;
      return {
        node,
        x: points[i].x,
        y: points[i].y,
        r: discovery
          ? sizeAmong(node, nodes)
          : prev ? prev.r : node.listeners ? sizeForListeners(node.listeners) : NODE_R,
        fromX: prevNow ? prevNow.x : points[i].x,
        fromY: prevNow ? prevNow.y : points[i].y,
        fresh: !prev,
      };
    });
    resolveOverlaps();
    transition = reducedMotion() ? 1 : 0;
    transitionFrom = performance.now();
    draw();
  }

  /** How big a node is next to the others here, when they are all there is. */
  function sizeAmong(node: ExploreNode, all: ExploreNode[]): number {
    if (!node.listeners) return NODE_R;
    const logs = all.filter((n) => n.listeners).map((n) => Math.log10(n.listeners!));
    const top = Math.max(...logs);
    const span = Math.max(top - Math.min(...logs), LEAST_SPAN);
    return NODE_R_MAX - ((NODE_R_MAX - LEAST_R) * (top - Math.log10(node.listeners))) / span;
  }

  /**
   * Where each of *this* System's wedges visually is right now, blending
   * `tagArcs` toward `fromTagArcs` the same way `currentWedges` does for
   * drawing — called just before both are overwritten by a new layout, so
   * the outgoing shape it captures is the one actually on screen instead of
   * whatever the previous transition was heading towards. A tag that's
   * mid-fade-out (in `fromTagArcs` but not the current `tagArcs`) keeps its
   * last real position; reappearing inside the same brief window it's
   * still fading is rare enough not to chase.
   */
  function currentTagArcs(): Map<string, TagArc> {
    const t = easeOut(clamp((performance.now() - transitionFrom) / TRANSITION_MS, 0, 1));
    const out = new Map<string, TagArc>();
    for (const arc of tagArcs) {
      if (arc.tag === UNTAGGED) continue;
      const from = fromTagArcs.get(arc.tag);
      out.set(
        arc.tag,
        from && t < 1
          ? {
              tag: arc.tag,
              start: from.start + (arc.start - from.start) * t,
              end: from.end + (arc.end - from.end) * t,
            }
          : arc,
      );
    }
    return out;
  }

  /**
   * This frame's wedges, `tagArcs` blended toward `fromTagArcs` by however
   * far the transition has got (`t`, already eased). A tag with no
   * predecessor grows in place instead of sliding, fading in via alpha
   * instead — the same treatment a brand-new node gets (`fresh`) — and a
   * tag that just dropped out keeps drawing at its last shape while it
   * fades out, rather than disappearing mid-frame.
   */
  function currentWedges(t: number): WedgeVisual[] {
    const out: WedgeVisual[] = [];
    const seen = new Set<string>();
    for (const arc of tagArcs) {
      if (arc.tag === UNTAGGED) continue;
      seen.add(arc.tag);
      const from = fromTagArcs.get(arc.tag);
      if (from && t < 1) {
        out.push({
          tag: arc.tag,
          start: from.start + (arc.start - from.start) * t,
          end: from.end + (arc.end - from.end) * t,
          alpha: 1,
        });
      } else {
        out.push({ tag: arc.tag, start: arc.start, end: arc.end, alpha: from ? 1 : t });
      }
    }
    if (t < 1) {
      for (const [tag, arc] of fromTagArcs) {
        if (seen.has(tag) || tag === UNTAGGED) continue;
        out.push({ tag, start: arc.start, end: arc.end, alpha: 1 - t });
      }
    }
    return out;
  }

  function show(next: System) {
    const previousPositions = new Map<string, { x: number; y: number }>();
    for (const p of placed) previousPositions.set(norm(p.node.name), currentPos(p));
    if (anchorPlaced) {
      previousPositions.set(norm(anchorPlaced.node.name), currentPos(anchorPlaced));
    }
    // On the very first System, there is no previous node to slide from —
    // except the bubble this exploration was opened from, if there was one
    // (`initialAnchorFrom`). Consumed once: a later hop that lands on an
    // artist not currently on screen has always just appeared at the
    // centre with no slide, and should keep doing that rather than reusing
    // a stale, unrelated map position.
    const anchorFrom = previousPositions.get(norm(next.anchor.name)) ?? initialAnchorFrom;
    initialAnchorFrom = null;

    system = next;
    focusedTag = null;
    expansion = [];
    place(next.neighbours);
    anchorPlaced = starAt(next.anchor, anchorFrom);
    setHover(null);
    highlighted = null;
    stuck = deadEnd(next, previousAnchor(state)?.name ?? null);

    transition = reducedMotion() ? 1 : 0;
    transitionFrom = performance.now();
    // Recentre on the new System, so travelling can't strand the visitor
    // off the edge of a view they panned earlier.
    renderTrail();
    if (infoBtn) infoBtn.hidden = false;
    renderPanel();
    recentre(true);
    if (panel) panel.scrollTop = 0;
    if (discovery) {
      const said = describePlace(next);
      // The sheet has its lines now, so this is how much room it takes.
      if (peeking()) recentre(true);
      setStatus(next.neighbours.length >= 3 && !stuck ? "" : said);
      announce(said);
      void loadEnrichment(hop, currentGenre ? next.neighbours : [next.anchor, ...next.neighbours]);
      return;
    }
    setStatus(
      stuck
        ? next.neighbours.length || galaxy.has(norm(next.anchor.name))
          ? "No further strong connections found here. That is a legitimate end of the road — go back, or return to your Galaxy."
          : `Nobody is listed as close to "${next.anchor.name}". If the name looks off, search for it above.`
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

  /**
   * Nothing may overlap once sizes stop being uniform and angles start
   * clustering by style (review — "make sure they don't overlap / either
   * by moving the orbit or sliding them around their own orbit"). A node is
   * mostly nudged sideways, along its own orbit; only when two nodes sit at
   * almost the same angle — sliding alone cannot separate them — does it
   * drift onto a slightly different orbit. `layoutSystem`'s own radius,
   * which is similarity and nothing else, is never touched by this; this
   * runs afterwards, once real per-node sizes exist, which `layoutSystem`
   * never sees.
   */
  function resolveOverlaps() {
    const margin = 6;
    const arcByTag = new Map(tagArcs.map((a) => [a.tag, a]));
    // Matches `place`'s own substitution: while a tag is focused every node
    // was laid out — and given its wedge — as that tag regardless of its
    // real one, so it has to be looked up the same way here too.
    const arcFor = (p: Placed) => arcByTag.get(focusedTag ?? p.node.tag ?? UNTAGGED);
    for (let pass = 0; pass < 40; pass++) {
      let moved = false;
      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          const a = placed[i];
          const b = placed[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 1e-6;
          const min = a.r + b.r + margin;
          if (dist >= min) continue;
          const push = (min - dist) / 2 + 0.5;
          const ux = dx / dist;
          const uy = dy / dist;
          nudge(a, -ux * push, -uy * push, arcFor(a));
          nudge(b, ux * push, uy * push, arcFor(b));
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  /**
   * Move a placed node by a vector, mostly along its orbit, a little across
   * it. When `arc` is given, the result is clamped back inside it — a node
   * sliding to make room for another must stay in the style wedge it was
   * placed into rather than drifting into a neighbour's (review — "either
   * by moving the orbit or sliding them around their own orbit", not out of
   * it); `layoutSystem`'s own initial spread already starts every node
   * inside its own arc, so this only ever has to correct drift this pass
   * introduces.
   */
  function nudge(p: Placed, vx: number, vy: number, arc?: TagArc) {
    const r = Math.hypot(p.x, p.y) || 1e-6;
    const rx = p.x / r;
    const ry = p.y / r;
    const tx = -ry;
    const ty = rx;
    const radial = vx * rx + vy * ry;
    const tangent = vx * tx + vy * ty;
    let nx = p.x + tx * tangent + rx * radial * 0.4;
    let ny = p.y + ty * tangent + ry * radial * 0.4;
    if (arc) {
      const radius = Math.hypot(nx, ny) || 1e-6;
      const raw = Math.atan2(ny, nx);
      // The arc's own bounds are unwrapped, cumulative radians (they can run
      // well past ±π), so try every lap of `raw` that could plausibly be
      // "inside" and keep whichever needs the least correction.
      let angle = raw;
      let bestDist = Infinity;
      for (const candidate of [raw - Math.PI * 2, raw, raw + Math.PI * 2]) {
        const clamped = clamp(candidate, arc.start, arc.end);
        const dist = Math.abs(candidate - clamped);
        if (dist < bestDist) {
          bestDist = dist;
          angle = clamped;
        }
      }
      nx = Math.cos(angle) * radius;
      ny = Math.sin(angle) * radius;
    }
    p.x = nx;
    p.y = ny;
  }

  const snapshot = () => placed.map((p) => currentPos(p));

  /** Resolve overlaps against a pre-change snapshot, then transition into it. */
  function settleFrom(before: { x: number; y: number }[]) {
    resolveOverlaps();
    let changed = false;
    placed.forEach((p, i) => {
      p.fromX = before[i].x;
      p.fromY = before[i].y;
      if (p.x !== before[i].x || p.y !== before[i].y) changed = true;
    });
    if (changed) {
      transition = reducedMotion() ? 1 : 0;
      transitionFrom = performance.now();
    }
    draw();
  }

  /**
   * Schedules `run` a debounced `ENRICHMENT_QUIET_MS` after the *last* call
   * to reach here, not the first — so a steady trickle of arrivals (typical
   * over a real, slow connection) collapses into the one flush once it
   * actually stops, rather than firing once per fixed window the whole
   * time enrichment keeps landing. `ENRICHMENT_MAX_WAIT_MS` caps how long a
   * trickle that never quite stops can put it off.
   */
  function debounceEnrichment(
    timer: number,
    deadline: number,
    run: () => void,
  ): { timer: number; deadline: number } {
    const now = performance.now();
    const nextDeadline = timer ? deadline : now + ENRICHMENT_MAX_WAIT_MS;
    clearTimeout(timer);
    const wait = Math.min(ENRICHMENT_QUIET_MS, Math.max(0, nextDeadline - now));
    const nextTimer = window.setTimeout(run, wait);
    return { timer: nextTimer, deadline: nextDeadline };
  }

  /**
   * A node's listener count just arrived — resize it and settle any overlap
   * that opens up. Several of these typically land within milliseconds of
   * each other (one per node, as each of a hop's similarity-list lookups
   * resolves), and on a slow connection can keep trickling in for seconds —
   * debounced into as few `settleFrom` calls as possible rather than
   * restarting the transition per node (review — "it's like it's loading 2
   * to 3 times").
   */
  function applyListeners(node: ExploreNode, value: number) {
    node.listeners = value;
    if (node === anchorPlaced?.node) return; // the star's size never depends on this
    const p = placed.find((q) => q.node === node);
    if (!p) return;
    if (!resettleTimer) resettleFrom = snapshot();
    if (discovery) for (const q of placed) q.r = sizeAmong(q.node, placed.map((o) => o.node));
    else p.r = sizeForListeners(value);
    ({ timer: resettleTimer, deadline: resettleDeadline } = debounceEnrichment(
      resettleTimer,
      resettleDeadline,
      () => {
        resettleTimer = 0;
        const before = resettleFrom!;
        resettleFrom = null;
        settleFrom(before);
      },
    ));
  }

  /**
   * A tag arriving late can shrink or grow every tag's arc, not just its
   * own node's — the whole System goes through the shared layout again
   * (review — "position around their own orbit could be influenced by the
   * style"). It can also be the tag a focus is waiting on: a neighbour
   * with no tag yet is invisible while a *different* tag is open
   * (`currentNodes` filters it out), so this checks the System's full
   * roster, not just what's currently drawn, or a neighbour confirming
   * the open tag after the fact would never reappear.
   *
   * Tags trickle in one lookup at a time same as listener counts, and each
   * one can reshuffle every wedge's share of the circle — debounced into as
   * few `place` calls as possible for the same reason.
   */
  function applyTag(node: ExploreNode, tag: string) {
    node.tag = tag;
    if (node === anchorPlaced?.node) return; // the star sits at the centre regardless
    if (!system) return;
    const known = system.neighbours.includes(node) || expansion.includes(node);
    if (!known) return;
    ({ timer: relayoutTimer, deadline: relayoutDeadline } = debounceEnrichment(
      relayoutTimer,
      relayoutDeadline,
      () => {
        relayoutTimer = 0;
        if (discovery && system) sortByStyle(system.neighbours);
        place(currentNodes());
        // The panel lists the same styles as the canvas (§21).
        renderPanel();
      },
    ));
  }

  /**
   * A tag was clicked (or activated from the panel's style list) — it opens
   * onto that style alone, the rest of the System dropping out of view
   * (`currentNodes`). Clicking the *same* tag again is the only way back
   * (review — "clicking again on that tag... to close it"): with every
   * other tag's wedge and label gone from the circle, there is nothing
   * else on screen to click into a different one.
   */
  function setFocus(tag: string) {
    if (!system) return;
    const next = focusedTag === tag ? null : tag;
    focusedTag = next;
    if (next === null) expansion = [];
    place(currentNodes());
    renderPanel();
    if (next) void expandFocus(next);
  }

  /**
   * The anchor's own similarity list already holds more matches than a
   * System ever shows (`buildSystem`'s `overflow`, EXP-REQ-9). Focusing a
   * tag is the one moment worth spending a burst of lookups on: which of
   * those hidden candidates share it. Nothing here is a new similarity
   * request (EXP-PRINCIPLE-3 stays intact) — only tag lookups, and only
   * for artists the anchor was already shown to be close to.
   */
  async function expandFocus(tag: string) {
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
    if (dead || token !== hop || focusedTag !== tag || !system) return;
    const direct = system.overflow.filter((n) => n.tag === tag);

    // That alone is often thin or empty — a tag rarely dominates the
    // anchor's own top-40 (review — "most of the time it doesn't add
    // any new artists"). So cast wider: whatever's already on screen
    // carrying this tag is itself a seed, and the similarity
    // data around *those* artists is exactly the same kind of lookup
    // travelling already spends one of per hop (EXP-REQ-13) — just
    // several of them, spent only at the moment of focusing, not
    // speculatively (EXP-PRINCIPLE-3). These new artists have no
    // similarity score to the anchor, so they sit at the outer rim —
    // the same treatment already given an artist kept with no known
    // match (EXP-REQ-14) — and their own tag is left for the normal
    // lazy fetch to confirm, same as any other new node, rather than
    // assumed from the seed that found them.
    const shown = new Set(
      [anchorPlaced?.node.name, ...currentNodes().map((n) => n.name), ...direct.map((n) => n.name)]
        .filter((n): n is string => !!n)
        .map(norm),
    );
    const seeds = placed
      .filter((p) => p.node.tag === tag)
      .map((p) => p.node.name)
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
    if (dead || token !== hop || focusedTag !== tag || !system) return;

    const matches = [...direct, ...found.values()].slice(0, FOCUS_LIMIT);
    if (!matches.length) return;
    expansion = matches;
    place(currentNodes());
    renderPanel();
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
    await Promise.all(
      nodes.map(async (node) => {
        const key = imageKey(node);
        const about = { urgent: true, id: node.id };
        await Promise.all([
          (async () => {
            // `decode()` resolves only once the bitmap is fully decoded and
            // free to paint — unlike `onload`, which fires once the bytes
            // are in but leaves the actual decode for whenever the image is
            // first drawn. Left to `onload`, that decode was landing inside
            // whichever transition frame happened to draw this node first,
            // every time a System's artwork was new — exactly the dropped
            // frames review reported ("doesn't happen once it's loaded").
            const done = () => images.has(key);
            if (saveData || (done() && node.image)) return;
            const url = node.image || (await api.artwork(node.name, about).catch(() => ""));
            if (dead || token !== hop || !url) return;
            node.image = url;
            if (node === anchorPlaced?.node) renderPanel();
            if (done()) return;
            const img = new Image();
            img.referrerPolicy = "no-referrer";
            img.src = url;
            try {
              await img.decode();
            } catch {
              return;
            }
            if (dead || token !== hop || !img.naturalWidth) return;
            images.set(key, img);
            draw();
          })(),
          (async () => {
            if (node.listeners !== undefined) return;
            const value = await api.listeners(node.name, about).catch(() => null);
            // Unknown stays at the starting size rather than the smallest.
            if (dead || token !== hop || !value) return;
            applyListeners(node, value);
          })(),
          (async () => {
            if (node.tag) return;
            const found = await api.tags(node.name, about).catch(() => []);
            if (dead || token !== hop || !found.length) return;
            if (discovery) node.styles = genresAmong(found, currentGenre?.name);
            const [style] = node.styles ?? found;
            if (style) applyTag(node, style);
          })(),
        ]);
      }),
    );
  }

  /* ── the trail (EXP-REQ-16) ───────────────────────────────────────── */

  function renderTrail() {
    if (!trailBar) return;
    trailBar.replaceChildren();

    const root = el("button", "trail__step trail__step--home");
    root.type = "button";
    root.textContent = discovery
      ? "All genres"
      : host.origin.kind === "cluster" ? host.origin.label : "Your Galaxy";
    root.title = discovery
      ? "Choose somewhere else to start"
      : host.origin.kind === "cluster"
        ? `Back to the ${host.origin.label} region of your Galaxy`
        : "Back to your Galaxy";
    root.addEventListener("click", () => (discovery ? discovery.onRestart() : host.onExit()));
    trailBar.append(root);

    // Only where you started and where you are now (review — a full path
    // has no visual effect beyond the current System, so it's not worth
    // the width): the intermediate hops are still reachable one at a time
    // through Back, or all at once through Return to Galaxy.
    trailBar.append(el("span", "trail__sep", "/"));
    const here = el("span", "trail__step is-here", shown(currentAnchor(state).name));
    here.setAttribute("aria-current", "true");
    trailBar.append(here);
  }

  /* ── the panel: the anchor, and everything around it ──────────────── */

  function renderPanel() {
    if (!panel || !system) return;
    panel.hidden = !panelOpen;
    const from = system;
    if (discovery) {
      panel.hidden = !panelOpen && !peeking();
      panel.classList.toggle("is-peek", peeking());
      panel.setAttribute("aria-label", currentGenre ? "Genre detail" : "Artist detail");
      if (infoBtn) infoBtn.textContent = currentGenre ? "Genre info" : "Artist info";
      rewriteInPlace(panel, () => writePlace(panel, from, discovery));
      return;
    }
    rewriteInPlace(panel, () => writePanel(panel, from));
  }

  /**
   * On a phone without a Galaxy the panel never closes altogether: its first
   * lines, with where to listen, stay along the bottom.
   */
  function peeking() {
    return Boolean(discovery && system && !panelOpen && sheet());
  }

  /** The panel for a place that nobody's listening stands behind. */
  function writePlace(panel: HTMLElement, { anchor, neighbours }: System, about: Discovery) {
    panel.replaceChildren();
    const genre = currentGenre;
    if (!genre) {
      const art = el("div", "detail__art");
      showCover(art, anchor.image);
      panel.append(art);
    }

    const body = el("div", "detail__body");
    const kicker = el("p", "detail__kicker");
    if (genre) {
      const ring = el("span", "finder__dot finder__dot--genre");
      ring.style.borderColor = genreColor(genre);
      ring.setAttribute("aria-hidden", "true");
      kicker.append(ring);
    }
    kicker.append(genre ? "Genre" : "Artist");
    const called = shown(anchor.name);
    body.append(kicker, el("h2", "detail__title", called));
    if (called !== anchor.name) body.append(el("p", "detail__original", anchor.name));

    const plays = genre ? 0 : about.playsOf(anchor.name);
    if (plays) body.append(el("p", "detail__plays", `${plural(plays, "play")} in your history`));

    const links = el("p", "detail__links detail__listen");
    const words = genre ? `${anchor.name} music` : anchor.name;
    for (const [site, href] of [
      ["YouTube", watchUrl(words)],
      ["Spotify", genre ? `https://open.spotify.com/search/${encodeURIComponent(anchor.name)}` : listenUrl(anchor.name)],
    ]) {
      const a = el("a", "listen", `${site} ↗`);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.setAttribute("aria-label", `Listen to ${called} on ${site} (opens a new tab)`);
      links.append(a);
    }
    if (sheet()) {
      const more = el("button", "listen listen--more", panelOpen ? "Close ▾" : "List ▴");
      more.type = "button";
      more.setAttribute("aria-expanded", String(panelOpen));
      more.addEventListener("click", () => {
        openPanel(!panelOpen);
        renderPanel();
        panel.scrollTop = 0;
        panel.querySelector<HTMLElement>(".listen--more")?.focus({ preventScroll: true });
      });
      links.append(more);
    }
    body.append(links);

    if (state.trail.length > 1) {
      body.append(el("p", "detail__near-head", "Your route"));
      const list = el("ol", "route");
      state.trail.forEach((stop, i) => {
        const li = el("li");
        if (i === state.trail.length - 1) {
          li.append(el("span", "route__here", shown(stop.name)));
          li.setAttribute("aria-current", "true");
        } else {
          const btn = el("button", "route__stop", shown(stop.name));
          btn.type = "button";
          btn.setAttribute("aria-label", `Back to ${shown(stop.name)}`);
          btn.addEventListener("click", () => goTo(placeAt(stop)));
          li.append(btn);
        }
        list.append(li);
      });
      body.append(list);
    }

    if (anchorStyles.length) {
      body.append(el("p", "detail__near-head", genre ? "Nearby genres" : "Their genres"));
      const list = el("p", "detail__tags");
      for (const style of anchorStyles) {
        const btn = el("button", "tag-toggle", style);
        btn.type = "button";
        btn.addEventListener("click", () => goTo({ kind: "genre", name: style }));
        list.append(btn);
      }
      body.append(list);
    }

    if (neighbours.length) {
      body.append(el("p", "detail__near-head", genre ? "Artists in this genre" : "Similar artists"));
      const list = el("ul", "detail__near");
      for (const node of neighbours) {
        const btn = el("button", "near");
        btn.type = "button";
        btn.append(el("span", "near__name", shown(node.name)));
        if (node.status === "explored") btn.append(el("span", "near__badge near__badge--visited", "visited"));
        if (!genre && node.match) btn.append(el("span", "near__score", `${Math.round(node.match * 100)}%`));
        btn.setAttribute("aria-label", [shown(node.name), statusWord(node), matchOf(node)].filter(Boolean).join(", "));
        markWhileOn(btn, node);
        btn.addEventListener("click", () => goTo(placeOf(node)));
        const li = el("li");
        li.append(btn);
        list.append(li);
      }
      body.append(
        list,
        el(
          "p",
          "detail__why",
          genre
            ? "Closer to the centre means the genre fits the artist better. Bigger means better known."
            : "Closer to the centre means more often played by the same people. Bigger means better known.",
        ),
      );
    }

    panel.append(body);
  }

  /** While a row is pointed at, so is its node: where am I in this System? (§21) */
  function markWhileOn(btn: HTMLElement, node: ExploreNode) {
    const find = () => placed.find((p) => p.node === node) || null;
    btn.addEventListener("focus", () => { highlighted = find(); draw(); });
    btn.addEventListener("blur", () => { highlighted = null; draw(); });
    btn.addEventListener("mouseenter", () => { hovered = find(); draw(); });
    btn.addEventListener("mouseleave", () => { hovered = null; draw(); });
  }

  function writePanel(panel: HTMLElement, { anchor }: System) {
    panel.replaceChildren();
    // A focused style is the whole System for as long as it is open, here as
    // on the canvas.
    const neighbours = currentNodes();

    const known = galaxy.get(norm(anchor.name));
    const art = el(
      "div",
      "detail__art" +
        (known ? "" : " detail__art--frontier"),
    );
    showCover(art, known?.image || anchor.image);

    const body = el("div", "detail__body");
    const kicker = el(
      "p",
      `detail__kicker${known ? "" : " detail__kicker--frontier"}`,
    );
    const swatch = el(
      "span",
      `detail__swatch${known ? "" : " detail__swatch--frontier"}`,
    );
    swatch.setAttribute("aria-hidden", "true");
    if (known) {
      swatch.style.background =
        known.cluster >= 0 && host.clusters[known.cluster]
          ? host.clusters[known.cluster].color
          : UNCLUSTERED;
    }
    kicker.append(
      swatch,
      document.createTextNode(
        known
          ? `In your Galaxy${
              known.cluster >= 0 && host.clusters[known.cluster]
                ? ` · ${host.clusters[known.cluster].label}`
                : ""
            }`
          : // The anchor is the artist being explored right now, so saying
            // it has been explored would be noise; that mark belongs on the
            // artists around it (§12).
            "Beyond your current Galaxy",
      ),
    );
    body.append(kicker, el("h2", "detail__title", anchor.name));

    // §12 — a play count only exists for an artist the Galaxy actually
    // holds. "0 plays" is never shown, because it is never known.
    if (known) {
      body.append(
        el(
          "p",
          "detail__plays",
          `${plural(known.plays, "play")} · ${periodInfo(host.period).suffix}`,
        ),
      );
    }

    const link = el("p", "detail__links");
    const a = el("a", undefined, "Find on Spotify ↗");
    a.href = listenUrl(anchor.name);
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    link.append(a);
    body.append(link);

    // §21 — the same "zoom in on a style" the canvas offers by clicking a
    // wedge label, reachable without a pointer: one toggle button per
    // style currently on screen.
    const tags = [...new Set(placed.map((p) => p.node.tag).filter((t): t is string => !!t))]
      .sort();
    if (tags.length) {
      const tagList = el("p", "detail__tags");
      for (const tag of tags) {
        const btn = el("button", "tag-toggle" + (tag === focusedTag ? " is-active" : ""), tag);
        btn.type = "button";
        btn.setAttribute("aria-pressed", String(tag === focusedTag));
        btn.addEventListener("click", () => setFocus(tag));
        tagList.append(btn);
      }
      body.append(tagList);
    }

    body.append(
      el(
        "p",
        "detail__near-head",
        stuck
          ? "No further strong connections found here"
          : focusedTag
            ? `Around this artist · ${focusedTag}`
            : "Around this artist",
      ),
    );

    if (stuck) {
      body.append(
        el(
          "p",
          "detail__why",
          "ListenBrainz has no further strong similarity data for this artist. " +
            "That is a legitimate end of the road — go back a step and take " +
            "another turning.",
        ),
      );
    }

    if (!neighbours.length) {
      /* nothing to list at all */
    } else {
      const list = el("ul", "detail__near");
      for (const node of neighbours) {
        const li = el("li");
        const known = node.status === "galaxy";
        const cat = known ? "played" : "new";
        const btn = el("button", `near near--${cat}`);
        btn.type = "button";
        const bar = el("span", "near__bar");
        bar.setAttribute("aria-hidden", "true");
        const fill = el("span", "near__fill");
        fill.style.width = `${Math.round(clamp(node.match ?? 0.04, 0.04, 1) * 100)}%`;
        fill.style.background = known ? UNCLUSTERED : GREEN;
        bar.append(fill);
        btn.append(
          el("span", "near__name", node.name),
          el("span", `near__badge near__badge--${cat}`, badgeFor(node)),
          bar,
          el(
            "span",
            "near__score",
            node.match ? `${Math.round(node.match * 100)}%` : "—",
          ),
        );
        btn.setAttribute(
          "aria-label",
          `${node.name}, ${statusWord(node)}${
            node.match ? `, ${Math.round(node.match * 100)} per cent match` : ""
          } — explore from here`,
        );
        markWhileOn(btn, node);
        btn.addEventListener("click", () => goTo(placeOf(node)));
        li.append(btn);
        list.append(li);
      }
      body.append(list);
      body.append(
        el(
          "p",
          "detail__why",
          "Distance from the centre is similarity to " +
            `${anchor.name} in ListenBrainz's listening data — closer means more alike. ` +
            "Size is how widely known an artist is on ListenBrainz, never bigger than the centre.",
        ),
      );
    }

    panel.append(art, body);
  }

  const badgeFor = (node: ExploreNode) =>
    node.status === "galaxy" ? "played" : "new";

  /* ── controls ─────────────────────────────────────────────────────── */

  backBtn?.addEventListener("click", () => {
    // One step back along the trail, or out of exploration entirely when
    // this is where it started (EXP-REQ-19).
    const before = back(state);
    host.onBack(before ? placeAt(currentAnchor(before)) : null);
  }, { signal });
  exitBtn?.addEventListener("click", () => host.onExit(), { signal });
  if (exitBtn) exitBtn.textContent = discovery ? "Exit to map" : "Return to Galaxy";
  if (infoBtn) infoBtn.textContent = "Artist info";
  function openPanel(open: boolean) {
    panelOpen = open;
    infoBtn?.setAttribute("aria-expanded", String(open));
    if (panel) {
      panel.hidden = !(open && system) && !peeking();
      panel.classList.toggle("is-peek", peeking());
    }
    recentre();
  }
  // Without a Galaxy the panel is where to listen and where to go next, so
  // it starts open wherever it doesn't cover the picture.
  if (infoBtn) infoBtn.hidden = Boolean(discovery);
  openPanel(Boolean(discovery) && !sheet());
  infoBtn?.addEventListener("click", () => openPanel(!panelOpen), { signal });
  $<HTMLButtonElement>("explore-zoom-in")?.addEventListener("click", () => zoomBy(1.45), { signal });
  $<HTMLButtonElement>("explore-zoom-out")?.addEventListener("click", () => zoomBy(1 / 1.45), { signal });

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
      color: known ? UNCLUSTERED : GREEN,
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
      // One layer at a time: the open style, the panel, then the way out.
      if (focusedTag) setFocus(focusedTag);
      else if (panelOpen && system) {
        openPanel(false);
        renderPanel();
        const door = sheet() && discovery ? panel?.querySelector<HTMLElement>(".listen--more") : infoBtn;
        door?.focus({ preventScroll: true });
      } else if (!discovery) host.onExit();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") zoomBy(1.45);
    else if (e.key === "-" || e.key === "_") zoomBy(1 / 1.45);
    else if (e.key === "0") {
      framed = true;
      recentre();
    } else if (e.key === "/" && search) {
      e.preventDefault();
      search.focus();
    }
  }, { signal });

  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  resize();
  if (host.entryFrom) {
    initialAnchorFrom = { x: toWorldX(host.entryFrom.x), y: toWorldY(host.entryFrom.y) };
  }
  if (host.takeFocus) (infoBtn?.offsetParent ? infoBtn : backBtn)?.focus({ preventScroll: true });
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
          awaited = "";
          draw();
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
    refresh: renderPanel,
    destroy() {
      dead = true;
      window.clearTimeout(slowTimer);
      life.abort();
      observer.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      clearTimeout(resettleTimer);
      resettleTimer = 0;
      clearTimeout(relayoutTimer);
      relayoutTimer = 0;
      images.clear();
      finder?.clear();
      setStatus("");
      placed = [];
      anchorPlaced = null;
      if (canvas) canvas.hidden = true;
      if (shell) shell.hidden = true;
      if (trailBar) trailBar.replaceChildren();
      if (panel) {
        panel.hidden = true;
        panel.classList.remove("is-peek");
        panel.replaceChildren();
      }
      if (tip) tip.hidden = true;
    },
  };
}
