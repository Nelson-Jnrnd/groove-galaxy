/**
 * What the URL says the page is showing.
 *
 * A map is either a rolling window (`?period=3month`) or a historical frame
 * (`?view=timeline&year=2024`) of one library: the visitor's own, or the
 * example (`?library=example`). The two are mutually exclusive views of the
 * same history (§41), so one small parser owns the whole question and
 * both the map and the timeline read the answer rather than each guessing at
 * the query string.
 *
 * `?view=explore` is the third view, and the only one with no history behind
 * it: a genre (`&genre=trip+hop`), an artist (`&artist=Portishead`), or with
 * neither, the choice of where to start.
 */
import type { LibraryId } from "./library.ts";
import { norm } from "./names.ts";
import { DEFAULT_PERIOD, parsePeriod, type Period } from "./period.ts";

/** Somewhere to be in the exploration that starts from nobody's listening. */
export interface Place {
  kind: "genre" | "artist";
  name: string;
  /**
   * The artist's MusicBrainz id, where it is known. It says which of several
   * namesakes is meant, and saves a shared link the search by name.
   */
  id?: string;
}

/** A genre and an artist can share a name: there is a band called Techno. */
export const placeKey = (place: Place) => `${place.kind}:${norm(place.name)}`;

export const samePlace = (a: Place | null, b: Place | null) =>
  a === b ||
  Boolean(a && b && placeKey(a) === placeKey(b) && (!a.id || !b.id || a.id === b.id));

export interface ViewState {
  library: LibraryId;
  /** The rolling window; kept even in timeline mode, so leaving restores it. */
  period: Period;
  mode: "map" | "timeline" | "discover";
  /** Selected historical frame, e.g. "2024". Null means "pick a sensible one". */
  frame: string | null;
  /**
   * The artist whose System is open, if any (EXP §17).
   *
   * An artist *name*, not an id: cluster numbers and bubble ids are
   * artefacts of one particular build of one particular map, whereas a name
   * still means the same artist after the map is rebuilt, or on somebody
   * else's Galaxy entirely. Exploration is a layer over the map named here,
   * not a separate mode — the Galaxy stays built underneath it, which is
   * what lets `Return to Galaxy` put the visitor back where they were.
   */
  explore: string | null;
  /** In "discover" only: where in it. Null is the screen it starts from. */
  place?: Place | null;
}

/**
 * Long enough for any real artist name, short enough that a hand-written
 * URL can't push an essay into the page (§24: malformed exploration
 * parameters degrade to the plain Galaxy).
 */
const MAX_EXPLORE = 120;

function parseExplore(raw: string | null): string | null {
  const name = (raw || "").trim().replace(/\s+/g, " ");
  if (!name || name.length > MAX_EXPLORE) return null;
  // Control characters are never part of a name and would land in the DOM.
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

const MBID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function parsePlace(params: URLSearchParams): Place | null {
  const genre = parseExplore(params.get("genre"));
  if (genre) return { kind: "genre", name: genre };
  const name = parseExplore(params.get("artist"));
  if (!name) return null;
  const id = (params.get("id") || "").toLowerCase();
  return MBID.test(id) ? { kind: "artist", name, id } : { kind: "artist", name };
}

const YEAR = /^\d{4}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isFrameId(value: string): boolean {
  return YEAR.test(value) || MONTH.test(value);
}

/**
 * `hasMine` is whether this browser holds a history of the visitor's own.
 * Without one there is only the example, whatever the address asks for: a
 * link from somebody else can't bring their listening with it.
 */
export function parseView(search: string, hasMine: boolean): ViewState {
  const params = new URLSearchParams(search);
  const library: LibraryId =
    hasMine && params.get("library") !== "example" ? "mine" : "example";
  const period = parsePeriod(params.get("period"));
  const view = (params.get("view") || "").trim().toLowerCase();
  if (view === "explore") {
    return {
      library, period, mode: "discover", frame: null, explore: null, place: parsePlace(params),
    };
  }
  const timeline = view === "timeline";
  if (!timeline) {
    return {
      library,
      period,
      mode: "map",
      frame: null,
      explore: parseExplore(params.get("explore")),
    };
  }

  const raw = (params.get("year") || params.get("month") || "").trim();
  return {
    library,
    period,
    mode: "timeline",
    frame: raw && isFrameId(raw) ? raw : null,
    // §19 — exploration runs from rolling-period Galaxies only, so the
    // parameter is dropped rather than half-honoured in a historical frame.
    explore: null,
  };
}

/**
 * The canonical query string for a state, or "" for the visitor's own
 * all-time map. Defaults are omitted, and playback never appears at all
 * (TE-REQ-27).
 */
export function toSearch(state: ViewState): string {
  const params = new URLSearchParams();
  if (state.mode === "discover") {
    // Whose map was left behind says nothing about this one.
    params.set("view", "explore");
    if (state.place) params.set(state.place.kind, state.place.name);
    if (state.place?.id) params.set("id", state.place.id);
    return `?${params}`;
  }
  if (state.library === "example") params.set("library", "example");
  if (state.mode === "timeline") {
    params.set("view", "timeline");
    if (state.frame) {
      params.set(state.frame.includes("-") ? "month" : "year", state.frame);
    }
    // The rolling window is remembered so that leaving the timeline returns
    // to the map the visitor came from rather than resetting to all time.
    if (state.period !== DEFAULT_PERIOD) params.set("period", state.period);
  } else {
    if (state.period !== DEFAULT_PERIOD) params.set("period", state.period);
    if (state.explore) params.set("explore", state.explore);
  }
  const query = params.toString();
  return query && `?${query}`;
}

/**
 * Two states describe the same map — nothing to rebuild.
 *
 * Deliberately blind to `explore`: travelling between Systems changes the
 * URL and the history entry, but the Galaxy underneath is the same one and
 * must not be torn down and refetched to show a different neighbourhood.
 * For the same reason, two places in "discover" are one view.
 */
export function sameView(a: ViewState, b: ViewState): boolean {
  if (a.mode === "discover" || b.mode === "discover") return a.mode === b.mode;
  return (
    a.library === b.library &&
    a.mode === b.mode &&
    (a.mode === "timeline"
      ? a.frame === b.frame
      : a.period === b.period)
  );
}
