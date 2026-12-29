/**
 * Groove Galaxy — the map.
 *
 * Draws a listening map onto a canvas and handles pan, zoom, hover, search,
 * selection and the keyboard route through it. The map is built live in the
 * browser (see lib/build.ts) rather than loaded from a precomputed file, so
 * this also drives the layout while it settles: bubbles appear as soon as
 * the artist list is known and visibly organise themselves over the next few
 * seconds as similarity arrives.
 *
 * It also owns which map is on screen. Three things can change that — whose
 * listening it is, the rolling period (7D…ALL) and entering or leaving the timeline
 * — and all three are the same operation: work out the view from the URL,
 * tear down whatever is showing, build the new one. The historical machinery
 * itself lives in scripts/timeline.ts and lib/{history,temporal}.ts and is
 * only loaded once somebody asks for it (§51, TE-REQ-20).
 *
 * One view is no map at all: exploring from a genre or an artist, with
 * nobody's listening behind it (docs/discover-spec.md). It is reached and
 * left the same way as the others.
 */
import {
  ACCENT,
  FONT,
  FRESH,
  GROUND,
  HALO,
  INK,
  PANEL,
  SOFT,
  UNCLUSTERED,
  freshA,
  inkA,
  plateColor,
  zoneColor,
} from "../lib/look.ts";
import {
  build,
  EmptyHistoryError,
  norm,
  type Artist,
  type BuildEvents,
  type BuildMeta,
  type Cluster,
} from "../lib/build.ts";
import * as cache from "../lib/cache.ts";
import {
  aggregateFrontier,
  FRONTIER_LIMIT,
  galaxyIndex,
  placeFrontier,
  type ExploreOrigin,
  type FrontierCandidate,
} from "../lib/explore.ts";
import * as api from "../lib/artists.ts";
import { loadExample } from "../lib/example.ts";
import { allArtists, findGenre, loadGenres, type GenreFile } from "../lib/genres.ts";
import { genreColor } from "../lib/sky.ts";
import { loadMine, topArtists, type Library, type LibraryId } from "../lib/library.ts";
import {
  adjacency,
  ForceLayout,
  mdsSeed,
  spiral,
  type Edge,
  type Point,
} from "../lib/layout.ts";
import { fitLabels, insideX, shorten, type LabelBox } from "../lib/labels.ts";
import { DEFAULT_PERIOD, PERIODS, periodInfo, type Period } from "../lib/period.ts";
import {
  parseView,
  placeKey,
  samePlace,
  sameView,
  toSearch,
  type Place,
  type ViewState,
} from "../lib/viewstate.ts";
import type { Explorer } from "./explorer.ts";
import type { Start } from "./start.ts";
import { fold, wireFinder, type Suggestion } from "./finder.ts";
import { wireImporter } from "./importer.ts";
import { isNarrow, keyIsTaken, rewriteInPlace, showCover } from "./panel.ts";

/* ─── Constants ──────────────────────────────────────────────────────── */

/** Screen radius (px) a bubble must reach before its name is drawn. */
const LABEL_AT = 15;
/**
 * The most played artists are named from further out, so that the overview
 * has names to find your way by.
 */
const LANDMARKS = 30;
const LANDMARK_AT = 6;
/** How many of an artist's strongest ties are drawn while nobody is picked. */
const RESTING_LINKS = 2;
/**
 * Bubbles are drawn this much bigger than the layout measures them. It leaves
 * room between them, and this is what that room is spent on.
 */
const SWELL = 1.15;
/** What a bubble casts on the ground under it. */
const SHADOW = "rgba(30, 41, 70, 0.14)";
/** How far a group's ground reaches past its bubbles, in world units. */
const ZONE_REACH = 37;
/** Two bubbles with less than this between them stand on one piece of ground. */
const ZONE_GAP = 92;
/** Zoomed in this far past the overview, the groups' names have gone. */
const GROUP_NAMES_UNTIL = 2.6;
/** Room above and below a group's name, on the plate it is written on. */
const PLATE = 4;
/** …and before its artwork is worth drawing rather than a flat disc. */
const ART_AT = 6;
/**
 * Only covers that can be seen are fetched: they come from the Internet
 * Archive, which is a library and not a picture service, and a few at a time
 * is what it does well.
 */
const MAX_CONCURRENT_IMAGES = 8;
const FLY_MS = 520;
/** How long Exploration Mode takes to fade/scale off the stage on the way out. */
const EXPLORE_LEAVE_MS = 260;
/** How much of the map is left visible outside a focused region (EXP-REQ-1). */
const DIMMED = 0.12;
/** Per-frame budget for layout passes, leaving the rest of the frame to draw. */
const LAYOUT_BUDGET_MS = 7;

/**
 * A name waiting to be drawn. Labels are collected while the bubbles are
 * drawn and written afterwards, so that no bubble can land on top of a name
 * — and both the Galaxy's artists and the frontier around them queue up in
 * the same list.
 */
interface Label {
  name: string;
  sx: number;
  sy: number;
  r: number;
  alpha: number;
  emphasised: boolean;
}

/* ─── Small helpers ──────────────────────────────────────────────────── */

const $ = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const clamp = (v: number, lo: number, hi: number) =>
  v < lo ? lo : v > hi ? hi : v;

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

const plural = (n: number, one: string, many = one + "s") =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/**
 * Where to hear an artist. The history came from Spotify, so that is where
 * the listener has an account.
 */
export const listenUrl = (name: string) =>
  `https://open.spotify.com/search/${encodeURIComponent(name)}/artists`;

/** Where to hear somebody, or a genre, without an account anywhere. */
export const watchUrl = (words: string) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(words)}`;

/* ─── Entry point ────────────────────────────────────────────────────── */

/** The caption's live line: what the map is doing right now. */
function setCaption(text: string) {
  const el = document.getElementById("caption-asof");
  if (el) el.textContent = text;
}

/**
 * The one thing assistive technology is told out loud. Deliberately separate
 * from the caption, which ticks over every fifteen artists while a graph
 * builds: that is progress worth seeing and not worth hearing three hundred
 * times (TP-REQ-25 / TE-REQ-32).
 */
export function announce(text: string) {
  const el = document.getElementById("live");
  if (el) el.textContent = text;
}

/** What each library is called, on the page and under a saved image. */
const TITLES: Record<LibraryId, string> = {
  mine: "Your listening",
  example: "Example listener",
};

export async function start(): Promise<void> {
  const stage = $<HTMLDivElement>("stage");
  const canvas = $<HTMLCanvasElement>("canvas");
  const veil = $<HTMLDivElement>("veil");
  const veilText = $<HTMLParagraphElement>("veil-text");
  const veilSub = $<HTMLParagraphElement>("veil-sub");

  api.stock(stage.dataset.similar!);

  /** The visitor's own history, once they have imported one. */
  let mine: Library | null = await loadMine();
  /** The library on screen. */
  let drawn: Library | null = null;
  /** What each library calls its artists, for the lookups. */
  const names = new WeakMap<Library, api.Names>();
  const parse = (search: string) => parseView(search, mine !== null);

  function speak(library: Library | null) {
    if (library) api.use(names.get(library)!);
  }

  /** The library being drawn, until it is on screen or given up on. */
  let incoming: Library | null = null;

  /** The plays behind a view, with the lookups set to its artists' names. */
  async function libraryOf(id: LibraryId, stale: () => boolean): Promise<Library> {
    const example = id === "example" || !mine ? await loadExample(stage.dataset.example!) : null;
    const library = example?.library ?? mine!;
    if (!names.has(library)) names.set(library, api.namesFor(example?.seeds));
    // Too late means that another map is up, with names of its own.
    if (!stale()) {
      speak(library);
      incoming = library;
    }
    return library;
  }

  /** The address of a view. With no query at all it still has a path. */
  const address = (state: ViewState) => location.pathname + toSearch(state);
  const titleOf = (library: LibraryId) =>
    `${library === "mine" ? "Your listening map" : "Example map"} · Groove Galaxy`;

  /** What the URL asks for… */
  let wanted = parse(location.search);
  /** …and what is actually on screen, which lags it when a load fails. */
  let showing: ViewState | null = null;
  let current: MapView | null = null;
  /** Bumped on every view change; stale callbacks check it and give up. */
  let generation = 0;
  /** The load that has nothing on screen yet, if there is one. */
  let loading: AbortController | null = null;

  /**
   * Drop a load before it has drawn anything. What is on screen belongs to
   * an earlier one and isn't touched.
   */
  function abandonLoad() {
    if (!loading) return;
    loading.abort();
    loading = null;
    generation++;
    speak(drawn);
    delete stage.dataset.busy;
    current?.restoreStatus();
  }

  /** The current address was added for a load that has shown nothing yet. */
  let provisional = false;
  /** The address it was added on top of. */
  let beneath = "";

  /**
   * Take back an address that never got anything on screen. The browser can
   * only step back when the entry below is the map being shown: it isn't
   * after a Back that was still loading, or a year that moved meanwhile.
   */
  function withdraw(shown: ViewState) {
    const bare = (state: ViewState) => toSearch({ ...state, explore: null });
    const above = provisional;
    provisional = false;
    if (above && bare(parse(beneath)) === bare(shown)) {
      history.back();
    } else {
      history.replaceState(history.state, "", address(shown));
    }
  }

  /** Said on the map itself: the caption line is too easy to miss. */
  const notice = $<HTMLDivElement>("notice");
  const noticeText = $<HTMLParagraphElement>("notice-text");
  const noticeAction = $<HTMLButtonElement>("notice-action");
  $<HTMLButtonElement>("notice-close").addEventListener("click", hideNotice);

  function hideNotice() {
    notice.hidden = true;
  }

  function showNotice(message: string, action: string, run: (() => void) | null) {
    noticeText.textContent = message;
    noticeAction.hidden = !run;
    noticeAction.textContent = action;
    noticeAction.onclick = () => {
      hideNotice();
      run?.();
    };
    notice.hidden = false;
  }

  /** REQ-24: never leave a blank canvas behind — say what happened. */
  function quiet(message: string, detail?: string) {
    stage.dataset.state = "empty";
    delete stage.dataset.busy;
    veil.hidden = false;
    setCaption("");
    veilText.textContent = message;
    veilSub.hidden = !detail;
    if (detail) veilSub.textContent = detail;
    const scope = document.getElementById("caption-scope");
    const aboutScope = document.getElementById("about-scope");
    if (scope) scope.textContent = "Nothing to map right now.";
    if (aboutScope) {
      aboutScope.textContent =
        "Normally: the most played artists of a listening history, " +
        "sized by play count and placed next to whichever artists the data " +
        "says they are most alike.";
    }
    announce(message);
  }

  const importer = wireImporter({
    mine: () => mine,
    onImported(library) {
      mine = library;
      const next: ViewState = {
        library: "mine",
        period: DEFAULT_PERIOD,
        mode: "map",
        frame: null,
        explore: null,
      };
      // Importing again leaves the address as it was, with a new map behind it.
      if (showing && sameView(showing, next)) {
        history.replaceState(null, "", address(next));
        reload(next);
      } else go(next);
    },
    onDeleted() {
      mine = null;
      if (lastMap?.library === "mine") lastMap = null;
      if (wanted.mode === "discover") {
        // Nothing here was built on it, so there is nothing to take away.
        wanted = showing = { ...wanted, library: "example" };
        history.replaceState(history.state, "", address(wanted));
        syncControls(wanted);
        explorer?.refresh();
        return;
      }
      // Whatever was still being looked up for it stops at the name.
      if (wanted.library === "mine") api.use(api.namesFor());
      const next: ViewState = { ...wanted, library: "example", mode: "map", frame: null, explore: null };
      if (wanted.library === "mine") {
        history.replaceState(null, "", address(next));
        // Gone means gone, also from the screen while the example loads.
        closeExplorer();
        current?.destroy();
        current = null;
        showing = null;
        drawn = null;
        reload(next);
      } else syncControls(wanted);
    },
    onShow: (library) =>
      go({ ...wanted, library, mode: "map", frame: null, explore: null }),
    onDiscover: () => openDiscover(),
  });

  /** Build a view again although its address hasn't changed. */
  function reload(state: ViewState) {
    provisional = false;
    wanted = state;
    render(state);
  }

  const periods = wirePeriodControl((period) =>
    go({ ...wanted, period, mode: "map", frame: null }),
  );

  const timelineEnter = document.getElementById("timeline-enter");
  timelineEnter?.addEventListener("click", () => {
    if (showing?.mode === "timeline") {
      go(showing); // already there; at most this calls off another load
      return;
    }
    // §41 — the rolling period is carried along untouched, so leaving the
    // timeline can put the visitor back where they came from.
    go({ ...wanted, mode: "timeline", frame: null });
  });

  /**
   * Move to another view. Everything that changes what is on screen — a
   * period button, another library, entering or leaving the timeline, the back
   * button — arrives here, so there is one place where the URL, the controls
   * and the canvas are made to agree (TP-REQ-6/10/12).
   */
  function go(next: ViewState, replace = false) {
    const sameMap = Boolean(showing && sameView(next, showing));
    if (
      sameMap &&
      sameView(next, wanted) &&
      next.period === wanted.period &&
      next.explore === wanted.explore &&
      samePlace(next.place ?? null, wanted.place ?? null)
    ) {
      return;
    }
    wanted = next;
    const url = address(next);
    if (sameMap && provisional && showing && toSearch(next) === toSearch(showing)) {
      // Back to what is on screen: the entry in between never showed anything.
      withdraw(showing);
    } else if (replace || provisional || location.pathname + location.search === url) {
      history.replaceState(history.state, "", url);
    }
    // Which System this entry was opened from, so Exploration Mode's own
    // Back button can tell whether the browser's would lead there too.
    else {
      beneath = location.search;
      history.pushState({ from: showing && spotOf(showing) }, "", url);
      provisional = !sameMap;
    }
    // Travelling between Systems changes which neighbourhood is on screen,
    // not which Galaxy it hangs off — so the map underneath is left exactly
    // as it was, which is the whole of `Return to Galaxy` (EXP-REQ-19).
    if (sameMap) {
      hideNotice();
      // Coming back to the map on screen while another is still on its way
      // means that other one is no longer wanted.
      abandonLoad();
      showing = next;
      syncControls(next);
      syncExplore(next);
      return;
    }
    render(next);
  }

  /** Which System a view is of, in a word that two views can be compared by. */
  function spotOf(state: ViewState): string {
    if (state.mode !== "discover") return norm(state.explore ?? "");
    return state.place ? placeKey(state.place) : "start";
  }

  /** Whether the browser's own Back leads to another System than this one. */
  const canStepBack = () => {
    const from = (history.state as { from?: string | null } | null)?.from;
    return typeof from === "string" && from !== spotOf(wanted);
  };

  window.addEventListener("popstate", () => {
    // TP-REQ-12 — Back and Forward are just another way of asking for a view.
    provisional = false;
    const next = parse(location.search);
    if (showing && sameView(next, showing)) {
      abandonLoad();
      wanted = next;
      showing = next;
      syncControls(next);
      // EXP-REQ-18 — Back walks the exploration route rather than rebuilding
      // an unrelated view.
      syncExplore(next);
      return;
    }
    wanted = next;
    render(next);
  });

  /** The genres, once somebody looks for something, to be found as well. */
  let genreFile: GenreFile | null = null;
  $("search").addEventListener("focus", () => {
    void loadGenres(stage.dataset.genres!).then((file) => { genreFile = file; }, () => {});
  });
  /** A genre's name typed on the map is a place too, though not on it. */
  function genreRows(query: string): Suggestion[] {
    const genre = genreFile && query.length > 2 && findGenre(genreFile, query);
    if (!genre) return [];
    return [{
      name: genre.name,
      note: "genre",
      kind: "genre",
      meant: true,
      color: genreColor(genre),
      run: () => openDiscover({ kind: "genre", name: genre.name }),
    }];
  }

  const discoverBtn = $<HTMLButtonElement>("discover-open");
  discoverBtn.addEventListener("click", () => {
    if (wanted.mode === "discover") exitDiscover();
    else openDiscover();
  });

  function syncControls(state: ViewState) {
    const discovering = state.mode === "discover";
    discoverBtn.hidden = discovering;
    discoverBtn.textContent = "Explore by genre or artist";
    discoverBtn.classList.toggle("caption__go", state.library === "example");
    discoverBtn.classList.toggle("caption__go--alt", state.library === "example");
    if (discovering) {
      stage.dataset.view = state.place ? "place" : "start";
      document.title = `${state.place?.name ?? "Explore by genre or artist"} · Groove Galaxy`;
      // Whichever map there is, this isn't it, so the way in is on offer.
      importer.sync("example");
      return;
    }
    delete stage.dataset.view;
    document.title = titleOf(state.library);
    importer.sync(state.library);
    periods.sync(state.period, state.mode === "map");
    if (timelineEnter) {
      timelineEnter.setAttribute(
        "aria-pressed",
        state.mode === "timeline" ? "true" : "false",
      );
    }
  }

  /** Hand the stage over to a freshly built view, retiring the old one. */
  function adopt(view: MapView, state: ViewState) {
    loading = null;
    provisional = false;
    const old = current;
    // An artist being read stays open, now with this map's own numbers.
    const reading =
      showing?.library === state.library ? (old?.selection?.name ?? null) : null;
    current = view;
    showing = state;
    drawn = incoming;
    delete stage.dataset.busy;
    stage.dataset.state = "ready";
    veil.hidden = true;
    if (old && old !== view) old.destroy();
    if (reading) {
      // The timeline is still being put together when it is adopted.
      queueMicrotask(() => {
        if (current === view) view.openArtist(reading);
      });
    }
  }

  /**
   * TP-REQ-19/20 — a period or timeline that refuses to load must not cost
   * the visitor the map they already had.
   */
  function failed(
    message: string,
    detail: string,
    state: ViewState,
    { again = true }: { again?: boolean } = {},
  ) {
    loading = null;
    speak(drawn);
    if (current && showing) {
      // The exploration that was open closed when the load began.
      showing = { ...showing, explore: null };
      delete stage.dataset.busy;
      current.restoreStatus();
      announce(`${message} Still showing ${describeView(showing)}.`);
      if (again) {
        // A refresh asks for the view that is already showing.
        const same = sameView(state, showing);
        showNotice(message, "Try again", () => (same ? render(wanted) : go(state)));
      }
      else showNotice(detail, "", null);
      wanted = showing;
      syncControls(showing);
      withdraw(showing);
      return;
    }
    quiet(message, detail);
    retryLoad.hidden = !again;
  }

  const retryLoad = $<HTMLButtonElement>("veil-again");
  retryLoad.addEventListener("click", () => render(wanted));

  function describeView(state: ViewState) {
    return state.mode === "timeline"
      ? `${TITLES[state.library]} · timeline`
      : `${TITLES[state.library]} · ${periodInfo(state.period).label}`;
  }

  function render(state: ViewState) {
    abandonLoad();
    if (state.mode === "discover") {
      enterDiscover(state);
      return;
    }
    if (showing?.mode === "discover") showing = null;
    closeStart();
    const token = ++generation;
    const load = new AbortController();
    loading = load;
    /** The map this load put on screen, once it has. */
    let mine: MapView | null = null;
    /**
     * Before it is on screen, a load is stale as soon as another begins.
     * After that it only is once its map has been replaced: a period that
     * fails to load must not leave the map behind it frozen.
     */
    const stale = () => (mine ? current !== mine : token !== generation);
    const show = (view: MapView, shown: ViewState) => {
      mine = view;
      adopt(view, shown);
    };
    // A different Galaxy is a different set of known artists, so whatever
    // was being explored around the old one no longer means anything (§18).
    closeExplorer();
    syncControls(state);
    hideNotice();
    // "…of N lookups came from the cache" is about this map alone.
    cache.stats.hits = 0;
    cache.stats.misses = 0;

    if (current) {
      // §9 — the working map dims and stays put rather than being replaced by
      // a blank canvas while the next one is fetched.
      stage.dataset.busy = "true";
      setCaption(`Loading ${describeView(state)}…`);
    } else {
      veilText.textContent = "Drawing the map…";
      setCaption("");
      veilSub.hidden = true;
      veil.hidden = false;
      retryLoad.hidden = true;
      stage.dataset.state = "loading";
    }
    announce(`Loading ${describeView(state)}.`);

    if (state.mode === "timeline") {
      renderTimeline(state, stale, show, load.signal);
      return;
    }

    let built: MapView | null = null;
    const events: BuildEvents = {
      onArtists(artists, meta) {
        if (stale()) return;
        if (state.library === "example") {
          meta.description = `An invented listener, to show how this works. ${meta.description}`;
        }
        built = boot(stage, canvas, veil, artists, meta, {
          playsLabel: (a) =>
            `${plural(a.plays, "play")} · ${periodInfo(state.period).suffix}`,
          imageCaption: () => describeView(state),
          // MVP-4 / §15 — any artist on the map is a door outward.
          onExplore: (name) => go({ ...wanted, explore: name }),
          genreRows,
        });
        show(built, state);
      },
      onEdges(edges, done, total) {
        if (!stale()) built?.setEdges(edges, done, total);
      },
      onClusters(clusters) {
        if (!stale()) built?.setClusters(clusters);
      },
      onEnriched(artist) {
        if (!stale()) built?.refreshArtist(artist.id);
      },
      onLabels(clusters) {
        if (!stale()) built?.setClusters(clusters);
      },
    };
    libraryOf(state.library, stale)
      .then((library) =>
        stale() ? 0 : build(library, TITLES[state.library], state.period, events),
      )
      .then((failed) => {
        if (stale()) return;
        built?.finish(failed);
        if (failed) incomplete(failed, built?.count ?? 0);
        // A shared exploration link builds the Galaxy first, then opens the
        // System it names on top of it (§17).
        if (state.explore && wanted.explore === state.explore) syncExplore(state);
        announce(
          `${describeView(state)} ready. ${plural(
            built ? built.count : 0,
            "artist",
          )}.`,
        );
        // Housekeeping only once nobody is waiting on the network.
        void cache.sweep();
      })
      .catch((err: unknown) => {
        if (stale()) return;
        if (built) {
          // This map is already usable; a late failure is not a takeover.
          built.finish(0);
          return;
        }
        report(err, state);
      });
  }

  /** The map is up, but some of what it is built on never came. */
  function incomplete(failed: number, total: number) {
    showNotice(
      failed < total
        ? `${plural(failed, "artist")} couldn't be looked up, so the map is missing some of its ties.`
        : "ListenBrainz isn't answering, so nothing on this map is placed by who sounds alike.",
      "Try again",
      () => render(wanted),
    );
  }

  /** The historical machinery, fetched only when somebody asks for it. */
  function renderTimeline(
    state: ViewState,
    stale: () => boolean,
    show: (view: MapView, shown: ViewState) => void,
    signal: AbortSignal,
  ) {
    void import("./timeline.ts")
      .then(({ startTimeline }) =>
        startTimeline({
          stage,
          canvas,
          veil,
          state,
          library: () => libraryOf(state.library, stale),
          onIncomplete: incomplete,
          title: TITLES[state.library],
          stale,
          signal,
          boot: (artists, meta, options) =>
            boot(stage, canvas, veil, artists, meta, options),
          adopt: (view, frame) => {
            if (stale()) return;
            const shown = { ...state, frame };
            show(view, shown);
            wanted = shown;
            history.replaceState(null, "", address(shown));
          },
          /**
           * TE-REQ-26 — the year is in the URL so it can be shared, but it
           * *replaces* rather than pushes: playing through eight years must
           * not leave eight entries for the back button to walk out of.
           */
          onFrame: (frame) => {
            if (stale()) return;
            const next: ViewState = { ...state, frame };
            showing = next;
            // While something else loads, the address is already about that.
            if (loading) return;
            wanted = next;
            history.replaceState(null, "", address(next));
          },
          onFrameRequest: (frame) => {
            if (!stale()) go({ ...wanted, mode: "timeline", frame });
          },
          onExit: () => {
            if (stale()) return;
            // §41 — back to the rolling period the visitor arrived with.
            go({ ...wanted, mode: "map", frame: null });
          },
          onError: (err) => {
            if (!stale()) report(err, state);
          },
        }),
      )
      .catch((err: unknown) => {
        if (!stale()) report(err, state);
      });
  }

  function report(err: unknown, state: ViewState) {
    if (err instanceof EmptyHistoryError) {
      failed(
        "Not enough listening to draw a map yet.",
        state.period === "overall"
          ? "This history needs at least three artists played more than once."
          : `Fewer than three artists were played more than once in ${periodInfo(state.period).phrase} of this history.`,
        state,
        { again: false },
      );
    } else {
      failed(
        "Couldn't load the map just now.",
        "Part of the page didn't come through. Check the connection and try again.",
        state,
      );
    }
  }

  /* ── Exploration Mode (§8–§11) ────────────────────────────────────
     A layer over the map rather than a replacement for it: the Galaxy
     stays built and keeps whatever region it was focused on, so leaving a
     System is a matter of taking the layer away again (EXP-REQ-19).      */

  let explorer: Explorer | null = null;
  /** What had the keyboard focus when exploration opened over it. */
  let focusBefore: HTMLElement | null = null;
  let explorerToken = 0;
  /** The map set aside for an exploration whose code is still downloading. */
  let opening: MapView | null = null;
  /** Set while a previous close's fade-out hasn't actually finished yet. */
  let pendingLeaveFinish: (() => void) | null = null;
  let explorerLeaveTimer = 0;

  /** Cut a leave transition short and tear the old instance down right away
   *  — used when a new exploration wants the stage before the last one's
   *  fade-out timer has run out (review — closing then reopening fast). */
  function flushExplorerLeave() {
    if (!pendingLeaveFinish) return;
    window.clearTimeout(explorerLeaveTimer);
    stage.classList.remove("explore-leave");
    const finish = pendingLeaveFinish;
    pendingLeaveFinish = null;
    finish();
  }

  function closeExplorer() {
    explorerToken++;
    if (opening) {
      // Called off before there was anything to show: just undo the setup.
      const map = opening;
      opening = null;
      stage.classList.remove("explore-enter");
      delete stage.dataset.explore;
      map.setDormant(false);
      returnFocus();
      return;
    }
    if (!explorer) return;
    const leaving = explorer;
    explorer = null;
    leaving.retire();
    // The map stays exactly as `setDormant` left it (EXP-REQ-19) and hidden
    // for the whole fade — nothing underneath moves until Exploration Mode
    // has actually finished receding, so the two never overlap mid-motion.
    const finish = () => {
      pendingLeaveFinish = null;
      // Asked before the layer is hidden: the browser takes its time to
      // notice that the focused button is gone.
      const lost = focusIsLost();
      leaving.destroy();
      delete stage.dataset.explore;
      current?.setDormant(false);
      if (lost) returnFocus();
      else focusBefore = null;
    };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      finish();
      return;
    }
    stage.classList.add("explore-leave");
    pendingLeaveFinish = finish;
    explorerLeaveTimer = window.setTimeout(() => {
      stage.classList.remove("explore-leave");
      finish();
    }, EXPLORE_LEAVE_MS);
  }

  /** The keyboard focus is nowhere, or on something about to be hidden. */
  function focusIsLost() {
    const active = document.activeElement;
    return (
      !active ||
      active === document.body ||
      Boolean(active.closest("#explore, #explore-detail"))
    );
  }

  /** Back to where the keyboard was, or to the door it can go out by again. */
  function returnFocus() {
    const before = focusBefore;
    focusBefore = null;
    const candidates = [
      before,
      // The panel may have been written again since, with a new button.
      stage.querySelector<HTMLElement>("#detail .detail__explore"),
      document.getElementById("reset"),
    ];
    for (const target of candidates) {
      // Focusing a text box on a phone would bring its keyboard up.
      if (!target?.isConnected || !target.offsetParent) continue;
      if (target instanceof HTMLInputElement && isNarrow()) continue;
      target.focus({ preventScroll: true });
      return;
    }
  }

  function originOf(view: MapView): ExploreOrigin {
    const focused = view.clusterFocus;
    return focused
      ? { kind: "cluster", clusterId: focused.id, label: focused.label }
      : { kind: "galaxy" };
  }

  function syncExplore(state: ViewState) {
    if (state.mode === "discover") {
      syncDiscover(state);
      return;
    }
    const token = ++explorerToken;
    if (state.mode !== "map" || !state.explore) {
      closeExplorer();
      return;
    }
    const map = current;
    if (!map) return;
    if (explorer) {
      explorer.travelTo({ kind: "artist", name: state.explore });
      return;
    }
    flushExplorerLeave();

    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!opening) {
      focusBefore =
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
          ? document.activeElement
          : null;
    }
    opening = map;
    stage.dataset.explore = "true";
    map.setDormant(true);
    // The anchor flies in from wherever this artist's own bubble was
    // sitting on the map, if it had one, the same way it later slides
    // between artists on every hop (review — "the clicked bubble becomes
    // the anchor"); a soft fade on the layer itself, toggled here rather
    // than inside Exploration Mode, covers the rest of the entrance since
    // the map underneath is plain `display: none` throughout, not a
    // crossfade partner. Held until `startExplorer` has actually sized its
    // canvas — starting the fade any earlier caught that one-off layout
    // cost (a fresh canvas's backing store) mid-motion instead of behind
    // still-transparent pixels (review — "stuttering in the animation").
    const entryFrom = map.screenPositionOf(state.explore) ?? undefined;
    if (!reduceMotion) stage.classList.add("explore-enter");
    // §23 — the exploration module is fetched the first time somebody asks
    // to explore, the same way the timeline is.
    void import("./explorer.ts")
      .then(({ startExplorer }) => {
        if (token !== explorerToken || map !== current) return;
        opening = null;
        explorer = startExplorer({
          stage,
          title: TITLES[state.library],
          period: state.period,
          origin: originOf(map),
          anchor: { kind: "artist", name: state.explore! },
          entryFrom,
          takeFocus: focusBefore !== null,
          artists: map.galaxyArtists,
          clusters: map.galaxyClusters,
          onTravel: ({ name }) => {
            map.markExplored(name);
            go({ ...wanted, explore: name });
          },
          onBack: (previous) => {
            // The browser's own Back, wherever this address was opened from
            // here. The trail is for a shared link, which has nothing behind
            // it, and for a failed hop, which left its address behind.
            if (canStepBack()) history.back();
            else go({ ...wanted, explore: previous?.name ?? null });
          },
          onFailed: ({ name: stillAt }) => {
            // The address follows what is on screen, so asking for the same
            // artist again counts as a new request.
            wanted = { ...wanted, explore: stillAt };
            showing = wanted;
            // The hop's own address goes, so that Back has nothing to trip on.
            const from = (history.state as { from?: string | null } | null)?.from;
            if (from && from === norm(stillAt)) history.back();
            else history.replaceState(history.state, "", address(wanted));
          },
          onExit: () => go({ ...wanted, explore: null }),
        });
        if (!reduceMotion) {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => stage.classList.remove("explore-enter"));
          });
        }
      })
      .catch(() => {
        if (token !== explorerToken) return;
        // Nothing to fall back to but the map itself, which is intact.
        opening = null;
        stage.classList.remove("explore-enter");
        delete stage.dataset.explore;
        map.setDormant(false);
        returnFocus();
        showNotice("Couldn't open exploration just now.", "", null);
        announce("Couldn't open exploration just now. Still showing the map.");
        wanted = { ...wanted, explore: null };
        history.replaceState(null, "", address(wanted));
      });
  }

  /* ── Exploring from a genre or an artist ──────────────────────────
     The same System View, with no Galaxy under it. There is no map to keep
     either: its lookups go by its own library's names, and would get lost
     among these. Coming back builds it again, which the cache makes quick. */

  let startScreen: Start | null = null;
  /** Why it opens, when that isn't because somebody asked for it. */
  let startNote = "";
  /** The map that was left, to go back to. */
  let lastMap: ViewState | null = null;
  let discoverNames: api.Names | null = null;
  /** The star that was chosen, for the centre to fly in from. */
  let chosenFrom: { x: number; y: number } | undefined;

  const openDiscover = (place: Place | null = null) =>
    go({ ...wanted, mode: "discover", frame: null, explore: null, place });

  function exitDiscover() {
    go(lastMap ?? { ...parse(""), library: mine ? "mine" : "example" });
    // The door it can go in by again.
    discoverBtn.focus({ preventScroll: true });
  }

  function closeStart() {
    startScreen?.destroy();
    startScreen = null;
  }

  function enterDiscover(state: ViewState) {
    closeExplorer();
    flushExplorerLeave();
    hideNotice();
    generation++;
    if (showing && showing.mode !== "discover") lastMap = { ...showing, explore: null };
    current?.destroy();
    current = null;
    drawn = null;
    showing = state;
    // There is something to see at once, so this address has earned its place.
    provisional = false;
    api.use((discoverNames ??= api.namesFor()));
    delete stage.dataset.busy;
    stage.dataset.state = "loading";
    veil.hidden = false;
    veilText.textContent = "Opening the sky…";
    veilSub.hidden = true;
    retryLoad.hidden = true;
    syncControls(state);
    syncDiscover(state);
  }

  /** How often the visitor played somebody, worked out when first asked. */
  let counted: { library: Library; plays: Map<string, number> } | null = null;
  function playsOf(name: string): number {
    if (!mine) return 0;
    if (counted?.library !== mine) {
      const { artists } = topArtists(mine, "overall");
      counted = { library: mine, plays: new Map(artists.map((a) => [norm(a.name), a.plays])) };
    }
    return counted.plays.get(norm(name)) ?? 0;
  }

  function syncDiscover(state: ViewState) {
    const place = state.place ?? null;
    const token = ++explorerToken;
    setCaption("");
    $("caption-scope").textContent = !place
      ? "No account and no listening history needed. Artists come from ListenBrainz and MusicBrainz."
      : place.kind === "genre"
        ? "Closer to the centre: the genre fits the artist better. Bigger: better known."
        : "Closer to the centre: more often played by the same people. Bigger: better known.";
    if (place && explorer) {
      explorer.travelTo(place, routeTo(place));
      return;
    }
    if (!place && startScreen) {
      // Changed their mind while the System was still fading in over it.
      closeExplorer();
      return;
    }

    void loadGenres(stage.dataset.genres!)
      .then(async (genres) => {
        if (place) {
          const { startExplorer } = await import("./explorer.ts");
          if (token === explorerToken) openPlace(place, genres, startExplorer);
        } else {
          const { showStart } = await import("./start.ts");
          if (token === explorerToken) openStart(genres, showStart);
        }
      })
      .catch(() => {
        if (token !== explorerToken) return;
        quiet("Couldn't load the genres just now.", "Check the connection and try again.");
        retryLoad.hidden = false;
        discoverBtn.hidden = false;
        discoverBtn.textContent = "Back to the map";
      });
  }

  /** The way to a place that was kept with its address, if there is one. */
  function routeTo(place: Place): Place[] {
    const route = (history.state as { route?: Place[] } | null)?.route ?? [];
    const last = route[route.length - 1];
    return last && samePlace(last, place) ? route : [];
  }

  function skyIsUp(genres: GenreFile) {
    // Well-known artists open without a search by name, also from a link.
    api.introduce(allArtists(genres));
    stage.dataset.state = "ready";
    veil.hidden = true;
  }

  function openStart(genres: GenreFile, showStart: typeof import("./start.ts").showStart) {
    skyIsUp(genres);
    const note = startNote;
    startScreen = showStart({
      genres,
      onChoose: (place, from) => {
        chosenFrom = from;
        openDiscover(place);
      },
      onExit: exitDiscover,
      note: startNote,
    });
    startNote = "";
    // The exploration that was here fades out over the sky.
    closeExplorer();
    announce((note ? `${note} ` : "") + "Where do you want to start? Search for a genre or an artist, or choose one of the genres.");
  }

  function openPlace(
    place: Place,
    genres: GenreFile,
    startExplorer: typeof import("./explorer.ts").startExplorer,
  ) {
    flushExplorerLeave();
    skyIsUp(genres);
    // A link can say one name and mean somebody else by its id.
    const real = place.id && api.nameOf(place.id);
    if (real && norm(real) !== norm(place.name)) {
      place = { ...place, name: real };
      wanted = showing = { ...wanted, place };
      history.replaceState(history.state, "", address(wanted));
      syncControls(wanted);
    }
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const { activeElement } = document;
    const typing = Boolean(activeElement && $("start").contains(activeElement));
    stage.dataset.explore = "true";
    if (!still) stage.classList.add("explore-enter");
    explorer = startExplorer({
      stage,
      title: "",
      period: DEFAULT_PERIOD,
      origin: { kind: "galaxy" },
      anchor: place,
      entryFrom: chosenFrom,
      takeFocus: typing,
      artists: [],
      clusters: [],
      onTravel: (next, instead) => go({ ...wanted, place: next }, instead),
      onBack: (previous) => {
        if (canStepBack()) history.back();
        else go({ ...wanted, place: previous });
      },
      onFailed: (stillAt) => {
        const { from } = (history.state ?? {}) as { from?: string | null };
        wanted = { ...wanted, place: stillAt };
        showing = wanted;
        syncControls(wanted);
        if (from && from === placeKey(stillAt)) history.back();
        else history.replaceState(history.state, "", address(wanted));
      },
      onExit: exitDiscover,
      discovery: {
        genres,
        moreUrl: stage.dataset.genresMore!,
        playsOf,
        // A reload brings the way here back with the address.
        route: routeTo(place),
        onArrived: (route) =>
          history.replaceState({ ...history.state, route: route.slice(-30) }, ""),
        onRestart: () => openDiscover(),
        onUnknown: (message) => {
          startNote = message;
          // Still there underneath, if it was chosen from it just now.
          startScreen?.say(message);
          if (canStepBack()) history.back();
          else go({ ...wanted, place: null }, true);
        },
      },
    });
    chosenFrom = undefined;
    if (still) closeStart();
    else {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => stage.classList.remove("explore-enter"));
      });
      window.setTimeout(() => {
        if (explorer) closeStart();
      }, EXPLORE_LEAVE_MS);
    }
  }

  // The URL is the source of truth from the very first frame, so a shared
  // link opens the period, the year and the artist it names.
  // Of what was kept with it, a reload only needs the way through Systems.
  history.replaceState(wanted.mode === "discover" ? history.state : null, "", address(wanted));
  render(wanted);
}

/* ─── the rolling-period control (TP-REQ-3/4/22/23) ──────────────────── */

/**
 * Six buttons, always visible, one of them pressed. Arrow keys move along
 * the row the way a segmented control should; the buttons themselves are
 * ordinary buttons, so they are keyboard-operable without any of that.
 *
 * Nothing here rebuilds the row when the map changes, which is what keeps a
 * keyboard user's focus where they left it while the new map loads
 * (TP-REQ-24).
 */
function wirePeriodControl(choose: (period: Period) => void) {
  const wrap = document.getElementById("periods");
  const buttons = new Map<Period, HTMLButtonElement>();
  if (wrap) {
    for (const info of PERIODS) {
      const btn = wrap.querySelector<HTMLButtonElement>(
        `[data-period="${info.value}"]`,
      );
      if (!btn) continue;
      buttons.set(info.value, btn);
      btn.addEventListener("click", () => choose(info.value));
    }
    wrap.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const order = [...buttons.values()];
      const at = order.indexOf(document.activeElement as HTMLButtonElement);
      if (at === -1) return;
      e.preventDefault();
      const next =
        order[(at + (e.key === "ArrowRight" ? 1 : order.length - 1)) % order.length];
      next.focus();
    });
  }

  return {
    sync(period: Period, isMap: boolean) {
      for (const [value, btn] of buttons) {
        const on = isMap && value === period;
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.classList.toggle("is-on", on);
      }
    },
  };
}

/* ─── The map proper ─────────────────────────────────────────────────── */

/** What `start()` keeps hold of so it can feed the map as data arrives. */
export interface MapView {
  setEdges(edges: Edge[], done: number, total: number): void;
  setClusters(clusters: Cluster[]): void;
  refreshArtist(id: number): void;
  /** The lookups are done; `failed` is how many of them never came back. */
  finish(failed: number): void;
  /** How many bubbles this map holds. */
  readonly count: number;
  /** Every listener, observer and pending image this map owns, released. */
  destroy(): void;

  /* ── the hooks the timeline drives the same renderer through ────────
     A temporal frame changes radii and opacity and nothing else, so it
     needs to write those and ask for a repaint — not to own a renderer of
     its own (§50: the renderer is handed a state, it does not reconstruct
     history).                                                            */

  /** Repaint now, after the caller has written radii/alpha onto artists. */
  redraw(): void;
  /** Radii changed enough that the framing should be recomputed. */
  remeasure(): void;
  /**
   * Re-frame on the whole map — but only while the visitor has not taken the
   * view over. Once they have panned or zoomed, the view is theirs.
   */
  refit(): void;
  /** Called once the reference layout has finished settling. */
  onSettled(fn: () => void): void;
  /** A copy of the settled reference coordinates (§20). */
  basePositions(): Point[];
  /** Freeze the force simulation — the timeline owns positions from here. */
  stopLayout(): void;
  /** Re-render the open detail panel, e.g. after moving to another year. */
  refreshDetail(): void;
  /** The sentence under the map. */
  setCaptionScope(text: string): void;
  /** The live line beside it. */
  setStatus(text: string): void;
  /** Put this map's own live line back after a message about something else. */
  restoreStatus(): void;
  /** Whichever artist the panel is open on, if any. */
  readonly selection: Artist | null;
  /** Open the panel on an artist by name, if this map has them. */
  openArtist(name: string): void;

  /* ── what Exploration Mode needs from the map (EXP §5, §14) ──────── */

  /** Frame and dim for one group, or `null` to show the whole Galaxy. */
  focusCluster(id: number | null): void;
  /** The group currently focused, if any — an exploration's origin. */
  readonly clusterFocus: Cluster | null;
  /** The Galaxy's artist set: what "in your Galaxy" means right now. */
  readonly galaxyArtists: Artist[];
  readonly galaxyClusters: Cluster[];
  /**
   * Where a named artist's bubble currently sits on screen, in stage
   * pixels — so an exploration opening from it can fly its anchor in from
   * that exact point instead of just appearing at the centre (review —
   * "the clicked bubble becomes the anchor"). Null if this map has no such
   * bubble (an artist explored straight from a URL, say).
   */
  screenPositionOf(name: string): { x: number; y: number; r: number } | null;
  /** Hand the stage to an exploration overlay, or take it back. */
  setDormant(on: boolean): void;
  /** Remember that an outside artist has been visited on this trail (§3). */
  markExplored(name: string): void;
}

export interface BootOptions {
  /** How a play count is worded — the active period or year decides it. */
  playsLabel?: (a: Artist) => string;
  /** The line written under a saved image: whose map, and of when. */
  imageCaption?: () => string;
  /** Extra detail-panel content for the artist, inserted after the title. */
  detailExtra?: (a: Artist) => Node | null;
  /**
   * How the panel ranks this artist, or null for no ranking at all. The
   * timeline passes null: its own block already gives the rank *within the
   * shown year*, and a second ranking by range total would contradict it.
   */
  rankLine?: (a: Artist) => string | null;
  /** Somebody opened or closed an artist (TE-REQ-16 pauses playback on it). */
  onSelect?: (a: Artist | null) => void;
  /** Timeline mode: the caller supplies coordinates, not the force layout. */
  externalPositions?: boolean;
  /**
   * Somebody asked to explore outward from an artist. Absent in the
   * timeline, where exploration is deliberately out of scope (§19) — and
   * the button simply isn't offered rather than being offered and refused.
   */
  onExplore?: (name: string) => void;
  /** Genres by the name that was typed in the search box. */
  genreRows?: (query: string) => Suggestion[];
}

/**
 * Which map currently owns the page's shared furniture — the legend, the
 * detail panel, the keyboard route, the search box. A map being retired
 * tidies those away only if a successor has not already claimed them, which
 * is the normal case when one period replaces another: the new map is built
 * and adopted first, and only then is the old one destroyed.
 */
let owner = 0;

function boot(
  stage: HTMLDivElement,
  canvas: HTMLCanvasElement,
  veil: HTMLDivElement,
  artists: Artist[],
  meta: BuildMeta,
  options: BootOptions = {},
): MapView {
  const mine = ++owner;
  /** Everything this map subscribes to, dropped in one go by `destroy()`. */
  const life = new AbortController();
  const signal = life.signal;
  let dead = false;
  const playsLabel =
    options.playsLabel || ((a: Artist) => plural(a.plays, "play"));
  const rankLine =
    options.rankLine === undefined ? defaultRankLine : options.rankLine;
  let ctx = canvas.getContext("2d", { alpha: false })!;
  const byId = new Map(artists.map((a) => [a.id, a]));

  // Whatever the last map left on the page belongs to the last map: an open
  // panel describing an artist in 2023 has no business surviving into the
  // 12-month map that replaced it.
  {
    const panel = $<HTMLElement>("detail");
    panel.hidden = true;
    panel.replaceChildren();
    const hoverTip = $<HTMLDivElement>("tip");
    hoverTip.hidden = true;
    const legendItems = $<HTMLUListElement>("legend-list");
    legendItems.replaceChildren();
    $<HTMLDivElement>("legend").hidden = true;
    delete stage.dataset.detail;
    const region = $<HTMLElement>("cluster-panel");
    region.hidden = true;
    region.replaceChildren();
  }
  let clusters: Cluster[] = [];
  const colorOf = (a: Artist) =>
    a.cluster >= 0 && clusters[a.cluster]
      ? clusters[a.cluster].color
      : UNCLUSTERED;

  /* ── the live layout ────────────────────────────────────────────────
     Everyone starts on an even spiral, which already reads as a map, and
     is pulled into shape as similarity arrives.                         */

  const radii = artists.map((a) => a.r);
  const layout = new ForceLayout();
  layout.reset(spiral(artists.length, Math.max(...radii) * 1.6), radii);
  syncPositions();

  function syncPositions() {
    for (let i = 0; i < artists.length; i++) {
      artists[i].x = layout.pos[i].x;
      artists[i].y = layout.pos[i].y;
    }
  }

  /** Bubbles move, so the extent has to be recomputed rather than read. */
  let bounds = { minX: -1, maxX: 1, minY: -1, maxY: 1 };
  function measure() {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const a of artists) {
      if (a.x - a.r < minX) minX = a.x - a.r;
      if (a.x + a.r > maxX) maxX = a.x + a.r;
      if (a.y - a.r < minY) minY = a.y - a.r;
      if (a.y + a.r > maxY) maxY = a.y + a.r;
    }
    const pad = Math.max(...radii);
    bounds = {
      minX: minX - pad, maxX: maxX + pad,
      minY: minY - pad, maxY: maxY + pad,
    };
  }
  measure();

  /* ── viewport ───────────────────────────────────────────────────── */

  let width = 0;
  let height = 0;
  let dpr = 1;
  const view = { cx: 0, cy: 0, scale: 1 };
  const biggestRadius = Math.max(...artists.map((a) => a.r));
  let fitScale = 1;
  let framed = false;
  /** Still on the overview: the map may re-frame itself. */
  let following = true;
  const home = { cx: 0, cy: 0, scale: 1 };

  const toScreenX = (x: number) => (x - view.cx) * view.scale + width / 2;
  const toScreenY = (y: number) => (y - view.cy) * view.scale + height / 2;
  const toWorldX = (sx: number) => (sx - width / 2) / view.scale + view.cx;
  const toWorldY = (sy: number) => (sy - height / 2) / view.scale + view.cy;

  function computeHome() {
    const { minX, maxX, minY, maxY } = bounds;
    const w = Math.max(maxX - minX, 1);
    const h = Math.max(maxY - minY, 1);
    // The search box and the period row float over the top of the stage, so
    // the overview is fitted underneath them rather than behind them.
    const free = Math.max(height - topInset - bottomInset, height * 0.5);
    fitScale = Math.min(width / w, free / h) * 0.94;
    // On a phone, fitting the whole map leaves every bubble a few pixels
    // across and unlabelled. Below that floor the default view zooms in
    // instead and lets the visitor pan for the edges. A larger screen always
    // gets the whole map.
    const readable = isNarrow() ? 15 / biggestRadius : 0;
    home.scale = Math.max(fitScale, readable);
    home.cx = (minX + maxX) / 2;
    home.cy = (minY + maxY) / 2 - (topInset - bottomInset) / 2 / home.scale;
  }

  /** How far down the controls reach, kept while exploration hides them. */
  let topInset = 0;
  /** …and how far up the periods do, which a phone has at the bottom. */
  let bottomInset = 0;
  const controls = stage.querySelector<HTMLElement>(".controls");

  function resize() {
    const rect = stage.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(rect.width, 1);
    height = Math.max(rect.height, 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const turned = framed && narrow !== isNarrow();
    narrow = isNarrow();
    if (controls?.offsetHeight) {
      const search = controls.querySelector<HTMLElement>(".finder")!;
      const periods = controls.querySelector<HTMLElement>(".periods")!;
      const top = controls.offsetTop;
      const below = periods.offsetTop > height / 2;
      topInset = top + Math.max(
        search.offsetTop + search.offsetHeight,
        below ? 0 : periods.offsetTop + periods.offsetHeight,
      );
      bottomInset = below ? height - top - periods.offsetTop : 0;
    }
    computeHome();
    if (!framed || following) {
      // Start on the overview the reset button returns to, and stay on it
      // when the stage changes size, until the visitor picks a view.
      framed = true;
      view.cx = home.cx;
      view.cy = home.cy;
      view.scale = home.scale;
    } else if (turned && selected) {
      // The panel has moved from the side to the bottom, or the other way.
      flyToArtist(selected, true);
    } else if (turned && focusCluster && onRegion) {
      frameRegion(regionOf(membersOf(focusCluster)));
    }
    draw();
  }
  let narrow = isNarrow();

  /* ── state ──────────────────────────────────────────────────────── */

  let hovered: Artist | null = null;
  let selected: Artist | null = null;
  let focused: Artist | null = null;
  /** Set while an exploration overlay owns the stage. */
  let dormant = false;

  /**
   * An artist beyond the Galaxy, drawn around the rim of a focused region.
   *
   * Deliberately not an `Artist` (§23): there is no play count, no radius
   * derived from one, and no cluster — this artist never went through the
   * Galaxy's clustering, and claiming a colour for it would say it had.
   */
  interface FrontierNode {
    candidate: FrontierCandidate;
    x: number;
    y: number;
    r: number;
    image: string;
  }

  let focusCluster: Cluster | null = null;
  let frontier: FrontierNode[] = [];
  let hoveredFrontier: FrontierNode | null = null;
  let selectedFrontier: FrontierNode | null = null;
  /** Non-null while the search box is narrowing things down. */
  let matches: Set<number> | null = null;

  /** Covers that have arrived, by artist. */
  let images = new Map<number, HTMLImageElement>();
  const imageFailed = new Set<number>();

  let dirty = true;
  let rafId = 0;
  const draw = () => {
    if (dead) return;
    dirty = true;
    if (!rafId) rafId = requestAnimationFrame(frame);
  };

  // Names measured before the typeface arrived have the wrong width.
  document.fonts?.addEventListener("loadingdone", () => {
    widths.clear();
    draw();
  }, { signal });

  /** The view moved, so what's worth fetching first has changed. */
  const reprioritise = () => {
    queueOrderStale = true;
    pumpImages();
  };

  /* ── artwork ─────────────────────────────────────────────────────
     A self-draining queue of the bubbles on screen that are big enough
     for a cover to be drawn on, filled as they are drawn. Every completion — success *or* failure —
     starts the next job, so one dead image can no longer wedge the whole
     pipeline the way a bare in-flight counter did. Jobs are re-sorted
     whenever the view moves, so what is being looked at comes first.     */

  let queue: Artist[] = [];
  const queued = new Set<number>();
  let activeImages = 0;
  let queueOrderStale = true;

  /** Honour a visitor who has asked their browser to save data. */
  const saveData = Boolean(
    (navigator as Navigator & { connection?: { saveData?: boolean } })
      .connection?.saveData,
  );

  function enqueue(a: Artist) {
    if (!a.image || queued.has(a.id) || imageFailed.has(a.id) || images.has(a.id)) return;
    queued.add(a.id);
    queue.push(a);
    queueOrderStale = true;
    pumpImages();
  }

  /** Distance from the centre of the viewport, in world units. */
  function offScreenness(a: Artist) {
    return Math.hypot(a.x - view.cx, a.y - view.cy);
  }

  /** Whether a cover for this artist would be seen right now. */
  function wantsArt(a: Artist) {
    const r = a.r * SWELL * view.scale;
    const x = toScreenX(a.x);
    const y = toScreenY(a.y);
    return r >= ART_AT && x + r > 0 && x - r < width && y + r > 0 && y - r < height;
  }

  function pumpImages() {
    if (dead) return;
    if (queueOrderStale && queue.length > 1) {
      // Nearest to the middle of the current view first, and within that
      // the bigger bubbles — which is the order a visitor notices them in.
      queue.sort(
        (a, b) => offScreenness(a) - offScreenness(b) || b.r - a.r,
      );
      queueOrderStale = false;
    }

    while (activeImages < MAX_CONCURRENT_IMAGES && queue.length) {
      const artist = queue.shift()!;
      // Scrolled past, or closed over, before its turn came.
      if (!wantsArt(artist)) {
        queued.delete(artist.id);
        continue;
      }

      activeImages++;
      const img = new Image();
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";

      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        activeImages--;
        queued.delete(artist.id);
        if (ok) {
          images.set(artist.id, img);
          draw();
        } else {
          imageFailed.add(artist.id);
        }
        pumpImages(); // the point of all this: always keep draining
      };

      // The Archive occasionally takes many seconds to find a cover.
      // Without this, one such request holds a slot indefinitely and the
      // queue drains ten times slower than it should.
      const timer = window.setTimeout(() => {
        img.src = ""; // abandon it
        done(false);
      }, 25000);

      img.onload = () => done(img.naturalWidth > 0);
      img.onerror = () => done(false);
      img.src = artist.image;
    }
  }


  /* ── drawing ────────────────────────────────────────────────────── */

  function frame() {
    rafId = 0;
    if (!dirty) return;
    dirty = false;
    render();
  }

  function render() {
    ctx.fillStyle = GROUND;
    ctx.fillRect(0, 0, width, height);

    const highlight = selected || hovered || focused;
    const linked = new Set<number>();
    if (highlight) {
      linked.add(highlight.id);
      for (const s of highlight.similar) linked.add(s.id);
    }

    drawZones(Boolean(highlight));

    // At rest, each artist's closest ties inside its own group: enough to see
    // what holds the group together, without turning the map into a hairball.
    drawRestingLinks(highlight ? 0.35 : 1);

    // Every link of whatever is currently in focus. This is the "why is this
    // here" answer made visible (REQ-9/REQ-13).
    if (highlight) {
      ctx.lineWidth = 1.5;
      for (const s of highlight.similar) {
        const other = byId.get(s.id);
        if (!other || other.r <= 0 || (other.alpha ?? 1) <= 0.12) continue;
        ctx.strokeStyle = inkA(0.22 + s.score * 0.5);
        ctx.beginPath();
        ctx.moveTo(toScreenX(highlight.x), toScreenY(highlight.y));
        ctx.lineTo(toScreenX(other.x), toScreenY(other.y));
        ctx.stroke();
      }
    }

    // EXP-REQ-7 — at rest a focused region is not covered in lines; the
    // links out only appear for the frontier artist being looked at.
    const showLinks = selectedFrontier || hoveredFrontier;
    if (showLinks && focusCluster) {
      ctx.lineWidth = 1;
      for (const link of showLinks.candidate.links) {
        const member = byId.get(link.artistId);
        if (!member) continue;
        ctx.strokeStyle = inkA(0.12 + link.match * 0.4);
        ctx.beginPath();
        ctx.moveTo(toScreenX(showLinks.x), toScreenY(showLinks.y));
        ctx.lineTo(toScreenX(member.x), toScreenY(member.y));
        ctx.stroke();
      }
    }

    const labels: Label[] = [];
    // Read every time: in the timeline, sizes change with the year.
    const sizes = artists.map((a) => a.r).sort((a, b) => b - a);
    const landmark = sizes[Math.min(LANDMARKS, sizes.length) - 1];

    for (const a of artists) {
      // A temporal frame the artist wasn't played in leaves them at zero
      // radius: nothing to draw, and nothing to trip over (TE-REQ-10).
      const own = a.alpha ?? 1;
      if (a.r <= 0 || own <= 0.01) continue;
      const r = a.r * SWELL * view.scale;
      const sx = toScreenX(a.x);
      const sy = toScreenY(a.y);
      if (sx + r < -40 || sx - r > width + 40) continue;
      if (sy + r < -40 || sy - r > height + 40) continue;

      const isMatch = !matches || matches.has(a.id);
      const isLinked = !highlight || linked.has(a.id);
      let alpha = own;
      // EXP-REQ-1 — a focused region keeps its members fully visible and
      // pushes the rest of the Galaxy well back, without moving anything.
      if (focusCluster && a.cluster !== focusCluster.id) alpha *= DIMMED;
      if (!isMatch) alpha *= 0.14;
      else if (!isLinked) alpha *= 0.5;

      const color = colorOf(a);
      ctx.globalAlpha = alpha;

      if (r > 5) {
        ctx.beginPath();
        ctx.arc(sx, sy + r * 0.09 + 1, r * 1.05, 0, Math.PI * 2);
        ctx.fillStyle = SHADOW;
        ctx.fill();
      }

      if (r >= ART_AT && !saveData) enqueue(a);
      const img = images.get(a.id);

      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);

      if (img && r >= ART_AT) {
        ctx.save();
        ctx.clip();
        ctx.drawImage(img, sx - r, sy - r, r * 2, r * 2);
        ctx.restore();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
      }

      // The cover is left as it is, and the ring says which group it is in:
      // that is what keeps 300 different covers reading as one map.
      const emphasised = a === selected || a === hovered || a === focused;
      if (emphasised || (img && r >= ART_AT)) {
        ctx.lineWidth = emphasised ? 3 : clamp(r * 0.09, 1.5, 3.5);
        ctx.strokeStyle = emphasised ? INK : color;
        ctx.stroke();
      }

      if (a === focused && a !== selected) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 5, 0, Math.PI * 2);
        ctx.strokeStyle = FRESH;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      if (
        r >= LABEL_AT ||
        (a.r >= landmark && r >= LANDMARK_AT) ||
        emphasised ||
        (matches && matches.has(a.id))
      ) {
        labels.push({
          name: a.name,
          sx,
          sy,
          r,
          alpha: clamp(alpha * 1.4, 0, 1),
          emphasised,
        });
      }
    }

    drawFrontier(labels);

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    interface Written extends LabelBox {
      label: Pick<Label, "alpha" | "emphasised">;
      text: string;
      font: string;
      /** The group this is the name of, when it isn't an artist's. */
      group?: Cluster;
    }
    const boxes = labels.map((label): Written => {
      const size = clamp(label.r * 0.34, 12, 16);
      const font = `${label.emphasised ? 700 : 600} ${size.toFixed(1)}px ${FONT}`;
      const text = label.emphasised && width > 800 ? label.name : shorten(label.name);
      const wide = textWidth(text, font);
      return {
        label,
        text,
        font,
        x: insideX(label.sx, wide, width),
        y: label.sy + label.r + 5,
        width: wide,
        height: size * 1.2,
        // Bigger bubbles are named first; anything dimmed comes after.
        priority: label.r * label.alpha,
        always: label.emphasised,
      };
    });
    boxes.push(...groupNames(Boolean(highlight || matches)));
    const written = fitLabels(boxes);
    // Pressed like the bubbles are, unless they are stepping aside.
    plates = written.flatMap(({ group, label, x, y, width, height }) =>
      group && label.alpha > 0.5 ? [{ group, x, y, width, height }] : []);
    for (const { label, text, font, x, y, width: wide, height: tall, group } of written) {
      // A fading artist's name fades with it rather than hanging over an
      // empty patch of map.
      ctx.globalAlpha = label.alpha;
      ctx.font = font;
      if (group) {
        // On a plate, because what is under it has the same colour.
        ctx.beginPath();
        ctx.roundRect(x - wide / 2, y, wide, tall, tall / 2);
        ctx.fillStyle = plateColor(group.color);
        ctx.fill();
        ctx.fillStyle = PANEL;
        ctx.fillText(text, x, y + PLATE);
        continue;
      }
      ctx.lineWidth = 3.5;
      ctx.lineJoin = "round";
      ctx.strokeStyle = HALO;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = INK;
      ctx.fillText(text, x, y);
    }
    ctx.globalAlpha = 1;

    /** The groups' names, written across the map like those of countries. */
    function groupNames(aside: boolean): Written[] {
      // A focused region has its name on the panel beside it.
      if (focusCluster) return [];
      const zoomed = view.scale / home.scale;
      const alpha = clamp((GROUP_NAMES_UNTIL - zoomed) / 0.6, 0, 1) * (aside ? 0.35 : 1);
      if (alpha <= 0.02) return [];
      const size = clamp(Math.min(width, height) * 0.024, 15, 19);
      const font = `700 ${size.toFixed(1)}px ${FONT}`;
      return clusters.flatMap((c): Written[] => {
        // Weighted by size, so that the name sits where the group is thickest
        // and follows the listening in the timeline.
        let x = 0, y = 0, weight = 0;
        for (const a of artists) {
          if (a.cluster !== c.id || a.r <= 0) continue;
          const w = a.r * a.r * (a.alpha ?? 1);
          x += a.x * w;
          y += a.y * w;
          weight += w;
        }
        if (!weight) return [];
        const sx = toScreenX(x / weight);
        const tall = size * 1.05 + PLATE * 2;
        const sy = toScreenY(y / weight) - tall / 2;
        const wide = textWidth(c.label, font) + size * 1.3;
        if (sx < 0 || sx > width) return [];
        const at = insideX(sx, wide, width);
        return [{
          label: { alpha, emphasised: false },
          text: c.label,
          font,
          group: c,
          x: at,
          y: sy,
          width: wide,
          height: tall,
          elsewhere: [-1.2, 1.2, -2.4, 2.4].map((n) => ({ x: at, y: sy + n * tall })),
          // Ahead of every artist's; the bigger group first.
          priority: 1e6 + c.size,
        }];
      });
    }
  }

  /**
   * The ground each group stands on, in its own colour: its bubbles, grown
   * until neighbours touch, so that where a group ends can be seen from afar.
   */
  function drawZones(aside: boolean) {
    ctx.lineCap = "round";
    for (const c of clusters) {
      const own = artists.filter((a) => a.cluster === c.id && a.r > 0 && (a.alpha ?? 1) > 0.05);
      const back = matches || (focusCluster && focusCluster.id !== c.id);
      // Opaque, so that the pieces it is made of don't show where they overlap.
      ctx.fillStyle = ctx.strokeStyle = zoneColor(c.color, back ? 0.3 : aside ? 0.6 : 1);
      ctx.beginPath();
      for (const a of own) {
        const r = (a.r + ZONE_REACH) * view.scale;
        ctx.moveTo(toScreenX(a.x) + r, toScreenY(a.y));
        ctx.arc(toScreenX(a.x), toScreenY(a.y), r, 0, Math.PI * 2);
      }
      ctx.fill();
      for (let i = 0; i < own.length; i++) {
        for (let j = i + 1; j < own.length; j++) {
          const [a, b] = [own[i], own[j]];
          if (Math.hypot(a.x - b.x, a.y - b.y) > a.r + b.r + ZONE_GAP) continue;
          ctx.lineWidth = (Math.min(a.r, b.r) * 2 + ZONE_REACH * 1.3) * view.scale;
          ctx.beginPath();
          ctx.moveTo(toScreenX(a.x), toScreenY(a.y));
          ctx.lineTo(toScreenX(b.x), toScreenY(b.y));
          ctx.stroke();
        }
      }
    }
    ctx.lineCap = "butt";
  }

  function drawRestingLinks(strength: number) {
    ctx.lineWidth = 1.25;
    for (const a of artists) {
      if (a.cluster < 0 || a.r <= 0) continue;
      let left = RESTING_LINKS;
      for (const s of a.similar) {
        const other = byId.get(s.id);
        if (!other || other.cluster !== a.cluster) continue;
        if (left-- <= 0) break;
        // Each tie once, although both ends may count it among their closest.
        const mutual = other.similar
          .filter((o) => byId.get(o.id)?.cluster === a.cluster)
          .slice(0, RESTING_LINKS)
          .some((o) => o.id === a.id);
        if (other.r <= 0 || (mutual && other.id < a.id)) continue;
        let alpha = 0.45 * strength * Math.min(a.alpha ?? 1, other.alpha ?? 1);
        if (focusCluster && a.cluster !== focusCluster.id) alpha *= DIMMED;
        if (matches) alpha *= 0.3;
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = colorOf(a);
        ctx.beginPath();
        ctx.moveTo(toScreenX(a.x), toScreenY(a.y));
        ctx.lineTo(toScreenX(other.x), toScreenY(other.y));
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Measuring text is slow enough to notice at three hundred names a frame. */
  const widths = new Map<string, number>();
  function textWidth(text: string, font: string): number {
    const key = `${font}|${text}`;
    let w = widths.get(key);
    if (w === undefined) {
      // Zooming passes through many sizes; don't keep them all for good.
      if (widths.size > 4000) widths.clear();
      ctx.font = font;
      w = ctx.measureText(text).width;
      widths.set(key, w);
    }
    return w;
  }

  /**
   * The artists just outside the Galaxy, drawn around the rim of the region
   * that reaches them (§7).
   *
   * Their visual language is deliberately *not* the map's: no group colour,
   * a dashed halo rather than a solid rim, and a lighter weight overall.
   * A frontier artist has not been through the Galaxy's clustering, so
   * painting it in a cluster's colour would claim a membership it does not
   * have — and the difference has to survive being seen in greyscale
   * (§7, §21), which is why it is a different *shape* of ring and not a
   * different hue.
   */
  function drawFrontier(labels: Label[]) {
    if (!frontier.length) return;
    for (const node of frontier) {
      const r = node.r * view.scale;
      const sx = toScreenX(node.x);
      const sy = toScreenY(node.y);
      if (sx + r < -60 || sx - r > width + 60) continue;
      if (sy + r < -60 || sy - r > height + 60) continue;

      const emphasised = node === selectedFrontier || node === hoveredFrontier;
      const visited = explored.has(norm(node.candidate.name));
      ctx.globalAlpha = emphasised ? 1 : 0.82;

      const img = frontierImages.get(norm(node.candidate.name));
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      if (img && r >= ART_AT) {
        ctx.save();
        ctx.clip();
        ctx.drawImage(img, sx - r, sy - r, r * 2, r * 2);
        // Desaturating wash: known territory is in colour, this is not.
        ctx.globalAlpha = (emphasised ? 1 : 0.82) * 0.45;
        ctx.fillStyle = PANEL;
        ctx.fillRect(sx - r, sy - r, r * 2, r * 2);
        ctx.restore();
        ctx.globalAlpha = emphasised ? 1 : 0.82;
      } else {
        ctx.fillStyle = inkA(0.08);
        ctx.fill();
      }

      // The border: dashed for an artist beyond the Galaxy, closed for one
      // that has been visited — so "explored" reads without colour too.
      ctx.setLineDash(visited ? [] : [4, 3]);
      ctx.lineWidth = emphasised ? 2.2 : 1.4;
      ctx.strokeStyle = emphasised
        ? INK
        : visited
          ? freshA(0.85)
          : inkA(0.55);
      ctx.stroke();
      ctx.setLineDash([]);

      // …plus a halo, which is what actually reads at a glance: these are
      // outside the border of the map rather than part of it.
      ctx.beginPath();
      ctx.arc(sx, sy, r + 4, 0, Math.PI * 2);
      ctx.strokeStyle = emphasised
        ? inkA(0.35)
        : inkA(0.13);
      ctx.lineWidth = 1;
      ctx.stroke();

      labels.push({
        name: node.candidate.name,
        sx,
        sy,
        r,
        alpha: emphasised ? 1 : 0.78,
        emphasised,
      });
    }
    ctx.globalAlpha = 1;
  }

  /* ── hit testing ────────────────────────────────────────────────── */

  /** Frontier nodes sit on top: they are the reason the region is focused. */
  function hitFrontier(sx: number, sy: number): FrontierNode | null {
    if (!frontier.length) return null;
    const wx = toWorldX(sx);
    const wy = toWorldY(sy);
    let best: FrontierNode | null = null;
    let bestDepth = Infinity;
    for (const node of frontier) {
      const grab = Math.max(node.r, 10 / view.scale);
      const d = Math.hypot(wx - node.x, wy - node.y);
      if (d <= grab && d - node.r < bestDepth) {
        bestDepth = d - node.r;
        best = node;
      }
    }
    return best;
  }

  /** Where the groups' names were last written. */
  let plates: { group: Cluster; x: number; y: number; width: number; height: number }[] = [];

  /** The group whose name is here: the same door as its entry in the legend. */
  function hitGroup(sx: number, sy: number): Cluster | null {
    return plates.find((p) =>
      Math.abs(sx - p.x) <= p.width / 2 && sy >= p.y - 4 && sy <= p.y + p.height + 4)?.group ?? null;
  }

  function hit(sx: number, sy: number): Artist | null {
    const wx = toWorldX(sx);
    const wy = toWorldY(sy);
    let best: Artist | null = null;
    let bestDepth = Infinity;
    for (const a of artists) {
      if (a.r <= 0 || (a.alpha ?? 1) <= 0.12) continue; // §26: gone means gone
      const dx = wx - a.x;
      const dy = wy - a.y;
      // Keep small bubbles tappable even when zoomed out (REQ-21).
      const r = a.r * SWELL;
      const grab = Math.max(r, 9 / view.scale);
      const d = Math.hypot(dx, dy);
      if (d <= grab && d - r < bestDepth) {
        bestDepth = d - r;
        best = a;
      }
    }
    return best;
  }

  /* ── camera moves ───────────────────────────────────────────────── */

  let animation = 0;

  function stopAnimation() {
    if (animation) cancelAnimationFrame(animation);
    animation = 0;
  }

  function flyTo(cx: number, cy: number, scale: number) {
    stopAnimation();
    following = false;
    const from = { ...view };
    const to = { cx, cy, scale: clamp(scale, fitScale * 0.45, fitScale * 14) };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      Object.assign(view, to);
      draw();
      return;
    }
    const t0 = performance.now();
    const step = (now: number) => {
      const t = clamp((now - t0) / FLY_MS, 0, 1);
      const e = easeOut(t);
      view.cx = from.cx + (to.cx - from.cx) * e;
      view.cy = from.cy + (to.cy - from.cy) * e;
      // Interpolate zoom geometrically — linear zoom reads as a lurch.
      view.scale = from.scale * Math.pow(to.scale / from.scale, e);
      draw();
      if (t < 1) animation = requestAnimationFrame(step);
      else {
        animation = 0;
        reprioritise();
      }
    };
    animation = requestAnimationFrame(step);
  }

  function flyToArtist(a: Artist, panelOpen = false) {
    // Close enough to read the neighbourhood, never so close it loses context.
    const target = clamp(
      Math.min(width, height) / (Math.max(a.r, 8) * 9),
      fitScale * 1.1,
      fitScale * 5,
    );
    const scale = Math.max(view.scale, target);
    // On a phone the panel covers the lower half of the stage, so the
    // artist it is about goes in the middle of what is left above it.
    const lift =
      panelOpen && isNarrow() ? height / 2 - (topInset + height * 0.42) / 2 : 0;
    flyTo(a.x, a.y + lift / scale, scale);
  }

  function zoomAbout(sx: number, sy: number, factor: number) {
    stopAnimation();
    following = false;
    onRegion = false;
    // What is under the pointer is about to be something else.
    setHover(null);
    setFrontierHover(null);
    const wx = toWorldX(sx);
    const wy = toWorldY(sy);
    view.scale = clamp(view.scale * factor, fitScale * 0.45, fitScale * 14);
    view.cx = wx - (sx - width / 2) / view.scale;
    view.cy = wy - (sy - height / 2) / view.scale;
    draw();
    reprioritise();
  }

  function resetView() {
    flyTo(home.cx, home.cy, home.scale);
    following = true;
  }

  /* ── pointer: pan, pinch, tap, hover ────────────────────────────── */

  const pointers = new Map<number, { x: number; y: number }>();
  let panning = false;
  let movedBy = 0;
  let last = { x: 0, y: 0 };
  let pinchDistance = 0;
  let pinchMiddle = { x: 0, y: 0 };

  const localPoint = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = localPoint(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      stopAnimation();
      panning = true;
      movedBy = 0;
      last = p;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
      pinchMiddle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      panning = false;
    }
  }, { signal });

  canvas.addEventListener("pointermove", (e) => {
    const p = localPoint(e);

    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);

    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      // Two fingers moving together drag the map as well as zooming it.
      view.cx -= (middle.x - pinchMiddle.x) / view.scale;
      view.cy -= (middle.y - pinchMiddle.y) / view.scale;
      pinchMiddle = middle;
      if (pinchDistance > 0 && d > 0) {
        zoomAbout(middle.x, middle.y, d / pinchDistance);
      }
      pinchDistance = d;
      return;
    }

    if (panning) {
      const dx = p.x - last.x;
      const dy = p.y - last.y;
      movedBy += Math.abs(dx) + Math.abs(dy);
      view.cx -= dx / view.scale;
      view.cy -= dy / view.scale;
      last = p;
      draw();
      reprioritise();
      return;
    }

    if (e.pointerType === "mouse") {
      const node = hitFrontier(p.x, p.y);
      if (node) setFrontierHover(node, e.clientX, e.clientY);
      else if (hitGroup(p.x, p.y)) {
        setHover(null);
        canvas.style.cursor = "pointer";
      } else {
        setHover(hit(p.x, p.y), e.clientX, e.clientY);
        if (!hovered) canvas.style.cursor = "grab";
      }
    }
  }, { signal });

  function endPointer(e: PointerEvent) {
    const wasPanning = panning;
    const p = pointers.get(e.pointerId) || localPoint(e);
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDistance = 0;
    if (pointers.size === 0) panning = false;
    if (pointers.size === 1 && !wasPanning) {
      // One finger of a pinch was lifted: the other carries on dragging, and
      // lifting it later must not count as a tap.
      panning = true;
      movedBy = Infinity;
      last = [...pointers.values()][0];
      return;
    }

    // A tap, not a drag.
    if (wasPanning && movedBy < 6 && e.type === "pointerup") {
      const node = hitFrontier(p.x, p.y);
      if (node) {
        // §21 — touch reaches everything a pointer does.
        selectFrontier(node);
        return;
      }
      const group = hitGroup(p.x, p.y);
      if (group) {
        setHover(null);
        enterCluster(group);
        return;
      }
      const target = hit(p.x, p.y);
      if (target) {
        // No tooltip for a tap: the panel it opens says the same and more,
        // and with no pointer to leave, the tooltip would never go away.
        select(target);
      } else {
        deselect();
        setHover(null);
      }
    }
  }

  canvas.addEventListener("pointerup", endPointer, { signal });
  canvas.addEventListener("pointercancel", endPointer, { signal });
  canvas.addEventListener("pointerleave", () => {
    if (!panning) {
      setHover(null);
      setFrontierHover(null);
    }
  }, { signal });

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      // Trackpads report tiny deltas, mice report large ones; normalise.
      const step = Math.exp(-clamp(e.deltaY, -60, 60) * 0.0032);
      zoomAbout(e.clientX - rect.left, e.clientY - rect.top, step);
    },
    { passive: false, signal },
  );

  /* ── keeping a copy ──────────────────────────────────────────────── */

  /**
   * Save the current view as a PNG.
   *
   * The canvas on screen can't be read back: covers come from another site,
   * and drawing them without its permission locks the canvas. So the visible
   * ones are asked for again with that permission, and the view is drawn a
   * second time on a canvas of its own. A cover that isn't allowed is left
   * out, and its bubble is drawn in its group's colour.
   */
  async function saveImage() {
    const button = $<HTMLButtonElement>("save");
    if (button.disabled) return;
    button.disabled = true;
    const before = status;
    const preparing = "Preparing the image…";
    setStatus(preparing);
    try {
      const readable = async (src: string) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.referrerPolicy = "no-referrer";
        img.src = src;
        const late = new Promise<never>((_, no) => window.setTimeout(no, 6000));
        await Promise.race([img.decode(), late]);
        return img;
      };
      const covers = new Map<number, HTMLImageElement>();
      const beyond = new Map<string, HTMLImageElement>();
      await Promise.all([
        ...[...images]
          .filter(([id]) => wantsArt(byId.get(id)!))
          .map(async ([id, held]) => {
            const img = await readable(held.src).catch(() => null);
            if (img) covers.set(id, img);
          }),
        ...frontier.map(async (node) => {
          const key = norm(node.candidate.name);
          const held = frontierImages.get(key);
          const img = held && (await readable(held.src).catch(() => null));
          if (img) beyond.set(key, img);
        }),
      ]);
      if (dead) return;

      const footer = 34;
      const scale = 2;
      const copy = document.createElement("canvas");
      copy.width = Math.round(width * scale);
      copy.height = Math.round((height + footer) * scale);
      const pen = copy.getContext("2d", { alpha: false })!;
      pen.setTransform(scale, 0, 0, scale, 0, 0);
      const live = { ctx, images, frontierImages };
      ctx = pen;
      images = covers;
      frontierImages = beyond;
      try {
        render();
      } finally {
        ({ ctx, images, frontierImages } = live);
      }
      pen.fillStyle = PANEL;
      pen.fillRect(0, height, width, footer);
      pen.font = `400 13px ${FONT}`;
      pen.textBaseline = "middle";
      pen.textAlign = "left";
      pen.fillStyle = SOFT;
      pen.fillText(options.imageCaption?.() ?? meta.title, 14, height + footer / 2);
      pen.textAlign = "right";
      pen.fillStyle = ACCENT;
      pen.fillText("Groove Galaxy", width - 14, height + footer / 2);

      const blob = await new Promise<Blob | null>((done) => copy.toBlob(done, "image/png"));
      if (!blob) throw new Error("no image");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "groove-galaxy.png";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      // The map may have had something newer to say in the meantime.
      if (status === preparing) setStatus(before);
      announce("Image saved.");
    } catch {
      setStatus("Couldn't save the image.");
      announce("Couldn't save the image.");
    } finally {
      button.disabled = false;
    }
  }

  /* ── hover tooltip (REQ-20) ─────────────────────────────────────── */

  const tip = $<HTMLDivElement>("tip");

  /**
   * The tooltip for an artist beyond the Galaxy. It never shows a play
   * count — not appearing in this Galaxy is not evidence of zero listening
   * (§12), so the honest thing to show is the connection that put it there.
   */
  function setFrontierHover(
    node: FrontierNode | null,
    clientX = 0,
    clientY = 0,
  ) {
    if (node) setHover(null);
    if (node !== hoveredFrontier) {
      hoveredFrontier = node;
      canvas.style.cursor = node ? "pointer" : "grab";
      draw();
    }
    if (!node) {
      if (!hovered) tip.hidden = true;
      return;
    }
    tip.hidden = false;
    tip.textContent = `${node.candidate.name} · beyond your Galaxy · ${plural(
      node.candidate.supportCount,
      "link",
    )} into this region`;
    positionTip(clientX, clientY);
  }

  function positionTip(clientX: number, clientY: number) {
    const rect = stage.getBoundingClientRect();
    const x = clamp(clientX - rect.left + 14, 8, rect.width - tip.offsetWidth - 8);
    const y = clamp(clientY - rect.top + 16, 8, rect.height - tip.offsetHeight - 8);
    tip.style.transform = `translate(${x}px, ${y}px)`;
  }

  function setHover(a: Artist | null, clientX = 0, clientY = 0) {
    if (a && hoveredFrontier) {
      hoveredFrontier = null;
      draw();
    }
    if (a !== hovered) {
      hovered = a;
      canvas.style.cursor = a ? "pointer" : "grab";
      draw();
    }
    if (!a) {
      tip.hidden = true;
      return;
    }
    tip.hidden = false;
    tip.textContent = `${a.name} · ${playsLabel(a)}`;
    positionTip(clientX, clientY);
  }

  /* ── detail panel (REQ-14/15/16) ────────────────────────────────── */

  const detail = $<HTMLElement>("detail");

  /** Where focus should land when the detail panel closes. */
  let returnFocusTo: HTMLElement | null = null;

  function select(
    a: Artist,
    {
      fly = false,
      takeFocus = false,
      returnTo = null,
    }: { fly?: boolean; takeFocus?: boolean; returnTo?: HTMLElement | null } = {},
  ) {
    if (dead) return;
    if (selected === a) {
      deselect();
      return;
    }
    selectedFrontier = null;
    selected = a;
    // TE-REQ-16 — reading an artist stops the timeline advancing under you.
    options.onSelect?.(a);
    if (fly) flyToArtist(a, true);
    renderDetail(a);
    syncA11y();
    draw();
    if (takeFocus) {
      returnFocusTo = returnTo || a11yButtons.get(a.id) || null;
      detail.focus();
    }
  }

  function deselect() {
    if (!selected && !selectedFrontier) return;
    selectedFrontier = null;
    if (selected) {
      selected = null;
      options.onSelect?.(null);
    }
    detail.hidden = true;
    detail.replaceChildren();
    delete stage.dataset.detail;
    syncA11y();
    draw();
    if (returnFocusTo) {
      // A region panel is rewritten as details arrive; its buttons don't last.
      const target = returnFocusTo.isConnected ? returnFocusTo : clusterPanel;
      returnFocusTo = null;
      target.focus();
    }
    // REQ-16: closing changes nothing about where the visitor is looking.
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

  function renderDetail(a: Artist) {
    const same = detailFor === a && !detail.hidden;
    detailFor = a;
    if (same) rewriteInPlace(detail, () => writeDetail(a));
    else {
      writeDetail(a);
      detail.scrollTop = 0;
    }
  }

  /** Whose panel is written down there, so a rewrite can keep its place. */
  let detailFor: Artist | null = null;

  function writeDetail(a: Artist) {
    detail.replaceChildren();
    detail.hidden = false;
    // On a phone the region panel and the artist panel want the same
    // bottom of the same screen; the artist you just opened wins, and
    // closing it brings the region back.
    stage.dataset.detail = "true";

    const close = el("button", "detail__close", "✕");
    close.type = "button";
    close.setAttribute("aria-label", "Close artist details");
    close.addEventListener("click", () => {
      const origin = returnFocusTo;
      deselect();
      if (!origin) search.focus();
    });

    const art = el("div", "detail__art");
    showCover(art, a.image);

    const body = el("div", "detail__body");

    const kicker = el("p", "detail__kicker");
    const swatch = el("span", "detail__swatch");
    swatch.style.background = colorOf(a);
    swatch.setAttribute("aria-hidden", "true");
    kicker.append(
      swatch,
      document.createTextNode(
        a.cluster >= 0 && clusters[a.cluster]
          ? clusters[a.cluster].label
          : "no strong ties on this map",
      ),
    );

    const title = el("h2", "detail__title", a.name);

    // §11 — a windowed play count says which window it is a count of, so
    // "47 plays" can never be mistaken for a lifetime total.
    const label = playsLabel(a);
    const [head, ...rest] = label.split(" · ");
    const rank = rankLine(a);
    const plays = el("p", "detail__plays");
    plays.append(
      el("strong", undefined, head),
      document.createTextNode(
        `${rest.length ? ` · ${rest.join(" · ")}` : ""}${rank ? ` — ${rank}` : ""}`,
      ),
    );

    body.append(kicker, title, plays);

    const extra = options.detailExtra?.(a);
    if (extra) body.append(extra);

    if (a.tags.length) {
      const tags = el("ul", "detail__tags");
      for (const t of a.tags) tags.append(el("li", "detail__tag", t));
      body.append(tags);
    }

    const link = el("p", "detail__links");
    const anchor = el("a", undefined, "Find on Spotify ↗");
    anchor.href = listenUrl(a.name);
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    link.append(anchor);
    body.append(link);

    // §15 — exploring never requires focusing a whole region first. One
    // artist you like is reason enough to look at what surrounds it.
    if (options.onExplore) {
      const explore = el("button", "detail__explore", "Explore from here →");
      explore.type = "button";
      explore.title = `Open the artists around ${a.name}`;
      explore.addEventListener("click", () => options.onExplore!(a.name));
      body.append(explore);
    }

    // REQ-13/REQ-15: the positioning, explained one artist at a time.
    const nearHead = el(
      "p",
      "detail__near-head",
      a.byHabit ? "You play them next to" : a.similar.length ? "Closest on this map" : a.unasked ? "Not looked up" : "Nothing close on this map",
    );
    body.append(nearHead);

    if (a.similar.length) {
      const list = el("ul", "detail__near");
      for (const s of a.similar) {
        const other = byId.get(s.id);
        if (!other) continue;
        const li = el("li");
        const btn = el("button", "near");
        btn.type = "button";
        const name = el("span", "near__name", other.name);
        const bar = el("span", "near__bar");
        bar.setAttribute("aria-hidden", "true");
        const fill = el("span", "near__fill");
        fill.style.width = `${Math.round(clamp(s.score, 0.04, 1) * 100)}%`;
        fill.style.background = colorOf(other);
        bar.append(fill);
        // A habit has an order, but no number that would mean anything.
        const score = el("span", "near__score", a.byHabit ? "" : s.score.toFixed(2));
        btn.setAttribute(
          "aria-label",
          a.byHabit
            ? `${other.name} — show on the map`
            : `${other.name}, similarity ${s.score.toFixed(2)} — show on the map`,
        );
        btn.append(name, bar, score);
        btn.addEventListener("click", (event) => {
          const origin = returnFocusTo;
          selected = null;
          select(other, { fly: true });
          returnFocusTo = origin;
          if (event.detail === 0) detail.focus();
        });
        li.append(btn);
        list.append(li);
      }
      body.append(list);
      body.append(
        el(
          "p",
          "detail__why",
          a.byHabit
            ? "ListenBrainz doesn't know yet who sounds like this artist, so your own listening decided where the bubble went."
            : "Similarity comes from what ListenBrainz users play together — it is what pulled these bubbles together.",
        ),
      );
    } else {
      body.append(
        el(
          "p",
          "detail__why",
          a.unasked
            ? "Who sounds like this artist couldn't be looked up."
            : "Nothing else here is strongly tied to this artist, so the bubble drifted to the edge rather than joining a group.",
        ),
      );
    }

    detail.append(close, art, body);
  }

  function defaultRankLine(a: Artist) {
    const rank = artists.filter((o) => o.plays > a.plays).length + 1;
    return `#${rank} most played of the ${artists.length} artists here`;
  }

  /* ── keyboard route through the bubbles (REQ-22) ─────────────────── */

  const a11yList = $<HTMLUListElement>("a11y-list");
  const a11yButtons = new Map<number, HTMLButtonElement>();

  {
    // A previous map's list is gone; this one owns the route now.
    a11yList.replaceChildren();
    const frag = document.createDocumentFragment();
    // Heaviest first, so tabbing starts somewhere meaningful.
    for (const a of [...artists].sort((x, y) => y.plays - x.plays)) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.tabIndex = -1;
      btn.setAttribute("aria-pressed", "false");
      btn.textContent = `${a.name}, ${playsLabel(a)}${groupPhrase(a)}`;
      btn.addEventListener("focus", () => {
        tabStop(btn);
        focused = a;
        flyToArtist(a);
        draw();
      });
      btn.addEventListener("blur", () => {
        if (focused === a) {
          focused = null;
          draw();
        }
      });
      btn.addEventListener("click", (event) => {
        // A click with no coordinates came from Enter/Space, i.e. a keyboard
        // user: move them into the panel rather than leaving them stranded
        // partway down a three-hundred-item list.
        select(a, { fly: true, takeFocus: event.detail === 0 });
      });
      a11yButtons.set(a.id, btn);
      li.append(btn);
      frag.append(li);
    }
    a11yList.append(frag);
    a11yList.addEventListener("keydown", (e) => {
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      const order = shownButtons();
      const at = order.indexOf(document.activeElement as HTMLButtonElement);
      const to = {
        ArrowDown: at + 1,
        ArrowRight: at + 1,
        ArrowUp: at - 1,
        ArrowLeft: at - 1,
        Home: 0,
        End: order.length - 1,
      }[e.key];
      if (at === -1 || to === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      order[clamp(to, 0, order.length - 1)].focus();
    }, { signal });
    tabStop(shownButtons()[0]);
  }

  /** The list in the order it is read, without artists missing this year. */
  function shownButtons() {
    return [...a11yList.querySelectorAll<HTMLButtonElement>("li:not([hidden]) > button")];
  }

  /**
   * The list is one stop for the Tab key and arrows move inside it, or
   * everything after it would be three hundred presses away.
   */
  function tabStop(btn?: HTMLButtonElement) {
    a11yList.querySelector('[tabindex="0"]')?.setAttribute("tabindex", "-1");
    if (btn) btn.tabIndex = 0;
  }

  /**
   * A group is named either after a tag ("french") or, before tags land,
   * after the artist at its heart ("around L'Impératrice") — which needs a
   * different sentence around it to read as English.
   */
  function groupPhrase(a: Artist) {
    const label = a.cluster >= 0 && clusters[a.cluster]
      ? clusters[a.cluster].label
      : "";
    if (!label) return ", not close to any group";
    return label.startsWith("around ")
      ? `, in the group ${label}`
      : `, in the ${label} group`;
  }

  /**
   * Group names only exist once clustering has run, and in the timeline both
   * the play counts and who is even here change with the year — so the
   * keyboard route is rewritten rather than written once. An artist the
   * listener wasn't playing in the selected year leaves the route entirely
   * (TE-REQ-34) rather than sitting in it as a silent zero.
   */
  function rebuildA11yLabels() {
    for (const [id, btn] of a11yButtons) {
      const a = byId.get(id);
      if (!a) continue;
      btn.textContent = `${a.name}, ${playsLabel(a)}${groupPhrase(a)}`;
      const item = btn.parentElement;
      if (item) item.hidden = a.r <= 0;
    }
    if (!a11yList.querySelector('li:not([hidden]) > [tabindex="0"]')) {
      tabStop(shownButtons()[0]);
    }
  }

  function syncA11y() {
    for (const [id, btn] of a11yButtons) {
      btn.setAttribute(
        "aria-pressed",
        selected && selected.id === id ? "true" : "false",
      );
    }
  }

  /* ── search (REQ-19) ────────────────────────────────────────────── */

  const search = $<HTMLInputElement>("search");

  /**
   * Names on the map first. Past those, any artist MusicBrainz knows is a place
   * exploration can start from, on a map that offers exploration at all.
   */
  const finder = wireFinder({
    input: search,
    list: $<HTMLUListElement>("results"),
    signal,
    local: (query) => {
      const found = artists
        .filter((a) => fold(a.name).includes(query))
        .sort((a, b) => {
          const ax = fold(a.name).startsWith(query) ? 0 : 1;
          const bx = fold(b.name).startsWith(query) ? 0 : 1;
          return Number(b.r > 0) - Number(a.r > 0) || ax - bx || b.plays - a.plays;
        })
        .map((a): Suggestion => ({
          name: a.name,
          // In the timeline, an artist can be missing from the shown year.
          note: a.r > 0 ? playsLabel(a) : "not played then",
          color: colorOf(a),
          run: (byKeyboard) => {
            selected = null;
            select(a, { fly: true, takeFocus: byKeyboard, returnTo: search });
          },
        }));
      // High enough to be seen, and still after the first of the artists.
      return [...found.slice(0, 7), ...(options.genreRows?.(query) ?? []), ...found.slice(7)];
    },
    remote: options.onExplore
      ? async (text) =>
          // Most answers tend to be on the map already, so ask for spares.
          (await api.searchArtists(text, 15))
            .filter(({ name }) => !galaxy.has(norm(name)))
            .slice(0, 6)
            .map(({ name }) => ({
              name,
              note: "beyond your map",
              run: () => options.onExplore!(name),
            }))
      : undefined,
    onQuery: (query) => {
      matches =
        query === null
          ? null
          : new Set(
              artists.filter((a) => fold(a.name).includes(query)).map((a) => a.id),
            );
      draw();
    },
    empty: "No artist by that name.",
  });

  /* ── zoom / reset controls (REQ-17, REQ-18) ─────────────────────── */

  $<HTMLButtonElement>("zoom-in").addEventListener(
    "click",
    () => zoomAbout(width / 2, height / 2, 1.45),
    { signal },
  );
  $<HTMLButtonElement>("zoom-out").addEventListener(
    "click",
    () => zoomAbout(width / 2, height / 2, 1 / 1.45),
    { signal },
  );
  $<HTMLButtonElement>("reset").addEventListener("click", () => {
    finder.clear();
    resetView();
  }, { signal });
  $<HTMLButtonElement>("save").addEventListener("click", () => void saveImage(), { signal });

  window.addEventListener("keydown", (e) => {
    // Exploration Mode has the stage, and the keyboard with it.
    if (dormant || keyIsTaken(e)) return;
    if (e.key === "Escape") {
      // One layer at a time: the artist, then the region behind it.
      if (selected || selectedFrontier) deselect();
      else if (focusCluster) leaveCluster();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") zoomAbout(width / 2, height / 2, 1.45);
    else if (e.key === "-" || e.key === "_")
      zoomAbout(width / 2, height / 2, 1 / 1.45);
    else if (e.key === "0") resetView();
    else if (e.key === "/") {
      e.preventDefault();
      search.focus();
    }
  }, { signal });

  /* ── legend (OQ-4/OQ-8) ─────────────────────────────────────────── */

  const legend = $<HTMLDivElement>("legend");
  const legendToggle = $<HTMLButtonElement>("legend-toggle");
  const legendBody = $<HTMLDivElement>("legend-body");
  const legendList = $<HTMLUListElement>("legend-list");
  let legendWired = false;
  const legendButtons = new Map<number, HTMLButtonElement>();

  /** Which legend entry reads as the region currently being explored. */
  function syncLegendState() {
    for (const [id, btn] of legendButtons) {
      const on = focusCluster !== null && focusCluster.id === id;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  function renderLegend() {
    if (!clusters.length) return;
    legend.hidden = false;
    legendList.replaceChildren();
    legendButtons.clear();
    for (const c of clusters) {
      const li = el("li", "legend__item");
      const btn = el("button", "legend__btn");
      btn.type = "button";
      const dot = el("span", "legend__dot");
      dot.style.background = c.color;
      dot.setAttribute("aria-hidden", "true");
      btn.append(dot, el("span", "legend__label", c.label));
      btn.append(el("span", "legend__count", String(c.size)));
      btn.title = `${c.size} artists, anchored by ${c.anchor}`;
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute(
        "aria-label",
        `Explore the ${c.label} region — ${c.size} artists, most played is ` +
          `${c.anchor}. Frames this part of the map and finds the artists just beyond it.`,
      );
      // EXP-REQ-1 — the legend is the way into a region. These are ordinary
      // buttons, so Enter and Space do exactly what a click does.
      btn.addEventListener("click", () => {
        enterCluster(focusCluster && focusCluster.id === c.id ? null : c);
      });
      legendButtons.set(c.id, btn);
      li.append(btn);
      legendList.append(li);
    }
    syncLegendState();

    if (legendWired) return;
    legendWired = true;
    legendToggle.addEventListener("click", () => {
      setLegendOpen(legendToggle.getAttribute("aria-expanded") !== "true");
    }, { signal });
  }

  function setLegendOpen(open: boolean) {
    legendToggle.setAttribute("aria-expanded", String(open));
    legendBody.hidden = !open;
  }

  /* ── Cluster Focus and the Frontier (EXP-REQ-1…7) ───────────────── */

  /**
   * Who counts as "in the Galaxy" — the artist set currently on screen,
   * nothing more. An artist missing from it has not been proven unheard;
   * it is simply not part of this map (§3).
   */
  const galaxy = galaxyIndex(artists);
  const clusterPanel = $<HTMLElement>("cluster-panel");
  const totalPlays = artists.reduce((sum, a) => sum + a.plays, 0);
  /** Outside artists visited during this exploration session (§3). */
  const explored = new Set<string>();
  let frontierImages = new Map<string, HTMLImageElement>();
  /** Bumped whenever the focused region changes; stale work checks it. */
  let frontierToken = 0;
  /** Whether the similarity lists for this region are still being read. */
  let frontierLoading = false;
  /** The view is still the one that framed this region. */
  let onRegion = false;

  const membersOf = (c: Cluster) => artists.filter((a) => a.cluster === c.id);

  /** Where a region sits and how far it reaches, in map coordinates. */
  function regionOf(members: Artist[]) {
    let cx = 0;
    let cy = 0;
    for (const m of members) {
      cx += m.x;
      cy += m.y;
    }
    const n = members.length || 1;
    cx /= n;
    cy /= n;
    let radius = 1;
    for (const m of members) {
      radius = Math.max(radius, Math.hypot(m.x - cx, m.y - cy) + m.r);
    }
    return { centre: { x: cx, y: cy }, radius };
  }

  /**
   * Frontier bubbles are all one size, and that size means nothing.
   * On the map a radius is a play count; an outside artist has no play
   * count here, so giving it a size derived from anything else would be a
   * second meaning for the same visual channel (EXP-REQ-11).
   */
  function frontierRadius(members: Artist[]) {
    const sorted = members.map((m) => m.r).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 16;
    return clamp(median * 0.62, 9, 26);
  }

  /**
   * EXP-REQ-1 — focus one region: frame it, dim the rest of the Galaxy,
   * open its panel, and go looking for what lies just beyond it. Nothing
   * moves: these are the Galaxy's own coordinates, zoomed into
   * (EXP-REQ-3/PRINCIPLE-4).
   */
  function enterCluster(c: Cluster | null) {
    const fromLegend = legend.contains(document.activeElement);
    deselect();
    frontierToken++;
    frontier = [];
    hoveredFrontier = null;
    const changed = focusCluster !== c;
    focusCluster = c;
    syncLegendState();

    if (!c) {
      clusterPanel.hidden = true;
      clusterPanel.replaceChildren();
      draw();
      if (changed) resetView();
      return;
    }

    const members = membersOf(c);
    if (!members.length) return;
    const region = regionOf(members);
    frontierLoading = true;
    clusterPanel.scrollTop = 0;
    renderClusterPanel(c, members);
    if (fromLegend) {
      // The legend has just stepped aside, and the pressed button with it.
      clusterPanel.focus({ preventScroll: true });
      if (isNarrow()) setLegendOpen(false);
    }
    frameRegion(region);
    draw();
    announce(
      `Focused on the ${c.label} group: ${plural(members.length, "artist")}. ` +
        "Looking for artists just beyond it.",
    );
    void loadFrontier(c, members, region);
  }

  /** Fit a region into the part of the stage its panel leaves free. */
  function frameRegion(region: { centre: Point; radius: number }) {
    const free = { left: 0, top: topInset, right: width, bottom: height - bottomInset };
    if (isNarrow()) free.bottom = height * 0.5;
    else free.left = clusterPanel.offsetLeft + clusterPanel.offsetWidth;
    const w = Math.max(free.right - free.left, 80);
    const h = Math.max(free.bottom - free.top, 80);
    const scale = clamp(
      Math.min(w, h) / (region.radius * 1.45 * 2),
      fitScale * 0.5,
      fitScale * 12,
    );
    flyTo(
      region.centre.x - (free.left + w / 2 - width / 2) / scale,
      region.centre.y - (free.top + h / 2 - height / 2) / scale,
      scale,
    );
    onRegion = true;
  }

  /** Back to the whole map, with the focus somewhere that still exists. */
  function leaveCluster() {
    const id = focusCluster?.id;
    enterCluster(null);
    const entry = id === undefined ? undefined : legendButtons.get(id);
    (entry?.offsetParent ? entry : legendToggle).focus();
  }

  /**
   * The region's frontier.
   *
   * EXP-REQ-21 — every one of these similarity lists was already fetched to
   * build the Galaxy, so this normally costs no network at all: the shared
   * cache answers, and what looks like a fan-out is a handful of reads.
   */
  async function loadFrontier(
    c: Cluster,
    members: Artist[],
    region: { centre: Point; radius: number },
  ) {
    const token = ++frontierToken;
    const lists = new Map<number, api.SimilarArtist[]>();
    await Promise.all(
      members.map(async (m) => {
        const list = await api.similar(m.name).catch(() => []);
        lists.set(m.id, list);
      }),
    );
    if (dead || token !== frontierToken || focusCluster !== c) return;

    const candidates = aggregateFrontier(members, lists, galaxy).slice(
      0,
      FRONTIER_LIMIT,
    );
    const r = frontierRadius(members);
    const positions = placeFrontier(
      candidates,
      new Map(members.map((m) => [m.id, { x: m.x, y: m.y }])),
      {
        centre: region.centre,
        radius: region.radius,
        gap: r * 2.8,
        spacing: r * 2.6,
      },
    );
    frontier = candidates.map((candidate, i) => ({
      candidate,
      x: positions[i].x,
      y: positions[i].y,
      r,
      image: "",
    }));
    frontierLoading = false;
    renderClusterPanel(c, members);
    draw();
    announce(
      frontier.length
        ? `${plural(frontier.length, "artist")} found just beyond the ${c.label} group.`
        : `No artists beyond the ${c.label} group that aren't already on this map.`,
    );
    void loadFrontierArt(token);
  }

  /**
   * EXP-REQ-20 / §13 — artwork is fetched for the frontier that is actually
   * on screen, and for nobody else. A node without a picture is a perfectly
   * good node; the similarity is the part that carries the meaning.
   */
  async function loadFrontierArt(token: number) {
    if (saveData) return;
    await Promise.all(
      frontier.map(async (node) => {
        const key = norm(node.candidate.name);
        if (frontierImages.has(key)) return;
        const url = await api.artwork(node.candidate.name).catch(() => "");
        if (dead || token !== frontierToken || !url) return;
        node.image = url;
        const img = new Image();
        img.decoding = "async";
        img.referrerPolicy = "no-referrer";
        img.onload = () => {
          if (dead || token !== frontierToken || !img.naturalWidth) return;
          frontierImages.set(key, img);
          draw();
        };
        // A missing picture is never a failure worth reporting (§22).
        img.onerror = () => {};
        img.src = url;
      }),
    );
  }

  /** EXP-REQ-2 — what this region is, and what is beyond it. */
  function renderClusterPanel(c: Cluster, members: Artist[]) {
    clusterPanel.hidden = false;
    rewriteInPlace(clusterPanel, () => writeClusterPanel(c, members));
  }

  /** The way to the next region, since the panel stands over the legend. */
  function regionStep(c: Cluster, delta: number) {
    const next = clusters[(c.id + delta + clusters.length) % clusters.length];
    const word = delta < 0 ? "Previous" : "Next";
    const btn = el("button", "cluster__step", delta < 0 ? "←" : "→");
    btn.type = "button";
    btn.title = `${word} group: ${next.label}`;
    btn.setAttribute("aria-label", `${word} group`);
    btn.addEventListener("click", () => enterCluster(next));
    return btn;
  }

  function writeClusterPanel(c: Cluster, members: Artist[]) {
    clusterPanel.replaceChildren();

    const close = el("button", "detail__close", "✕");
    close.type = "button";
    close.setAttribute("aria-label", "Leave this region and show the whole Galaxy");
    close.addEventListener("click", leaveCluster);

    const head = el("div", "cluster__top");
    head.append(el("p", "cluster__kicker", "Explore this region"));
    if (clusters.length > 1) head.append(regionStep(c, -1), regionStep(c, 1));
    const title = el("h2", "cluster__title", c.label);
    const swatch = el("span", "cluster__swatch");
    swatch.style.background = c.color;
    swatch.setAttribute("aria-hidden", "true");
    title.prepend(swatch);

    const share = totalPlays
      ? ` · ${Math.round((c.plays / totalPlays) * 100)}% of this Galaxy`
      : "";
    const facts = el(
      "p",
      "cluster__facts",
      `${plural(members.length, "artist")}${share}`,
    );

    const coreHead = el("p", "cluster__head", "Core artists");
    const core = el("ul", "cluster__core");
    for (const a of [...members].sort((x, y) => y.plays - x.plays).slice(0, 4)) {
      const li = el("li");
      const btn = el("button", "cluster__core-btn", a.name);
      btn.type = "button";
      btn.addEventListener("click", (event) =>
        select(a, { fly: true, takeFocus: event.detail === 0, returnTo: btn }),
      );
      li.append(btn);
      core.append(li);
    }

    const why = el(
      "p",
      "cluster__why",
      "This group emerged from the similarity data itself — nobody sorted " +
        "these artists into it, and its name is simply the tag most " +
        "distinctive to whoever landed here.",
    );

    clusterPanel.append(close, head, title, facts, coreHead, core, why);

    const beyondHead = el("p", "cluster__head", "Beyond this region");
    clusterPanel.append(beyondHead);

    if (!frontier.length) {
      clusterPanel.append(
        el(
          "p",
          "cluster__why",
          frontierLoading
            ? "Looking for artists just outside your Galaxy…"
            : "Nothing found just outside your Galaxy from here.",
        ),
      );
      return;
    }

    clusterPanel.append(
      el(
        "p",
        "cluster__facts",
        `${plural(frontier.length, "nearby artist")} outside your current Galaxy`,
      ),
    );

    // The same nodes as a list — which is what makes them keyboard
    // reachable and touch-friendly, and where the "why is this here"
    // answer lives in text rather than in a line on a canvas (§21).
    const list = el("ul", "cluster__frontier");
    for (const node of frontier) {
      const li = el("li");
      const btn = el("button", "frontier-item");
      btn.type = "button";
      btn.append(el("span", "frontier-item__name", node.candidate.name));
      btn.append(
        el(
          "span",
          "frontier-item__support",
          `${node.candidate.supportCount} link${
            node.candidate.supportCount === 1 ? "" : "s"
          }`,
        ),
      );
      btn.setAttribute(
        "aria-label",
        `${node.candidate.name}, beyond your Galaxy, connected to ` +
          `${plural(node.candidate.supportCount, "artist")} in this region — show why`,
      );
      btn.addEventListener("click", (event) => {
        selectFrontier(node, { fly: true });
        if (event.detail === 0 && selectedFrontier) {
          returnFocusTo = btn;
          detail.focus();
        }
      });
      li.append(btn);
      list.append(li);
    }
    clusterPanel.append(list);
  }

  /** EXP-REQ-7 — the links back into the region, on demand. */
  function selectFrontier(node: FrontierNode, { fly = false } = {}) {
    if (selectedFrontier === node) {
      deselect();
      return;
    }
    deselect();
    selectedFrontier = node;
    renderFrontierDetail(node);
    if (fly) {
      flyTo(node.x, node.y, Math.max(view.scale, fitScale * 1.2));
    }
    draw();
  }

  /**
   * §12 — what an artist beyond the Galaxy gets to say about itself.
   *
   * Never a play count, and never "0 plays": this map does not know what
   * the listener has played outside their own top artists, so the only
   * honest claim is the one about similarity.
   */
  function renderFrontierDetail(node: FrontierNode) {
    const { candidate } = node;
    detailFor = null;
    detail.replaceChildren();
    detail.hidden = false;
    stage.dataset.detail = "true";

    const close = el("button", "detail__close", "✕");
    close.type = "button";
    close.setAttribute("aria-label", "Close artist details");
    close.addEventListener("click", () => deselect());

    const art = el("div", "detail__art detail__art--frontier");
    showCover(art, node.image);

    const body = el("div", "detail__body");
    const visited = explored.has(norm(candidate.name));

    const kicker = el("p", "detail__kicker detail__kicker--frontier");
    const ring = el("span", "detail__swatch detail__swatch--frontier");
    ring.setAttribute("aria-hidden", "true");
    kicker.append(
      ring,
      document.createTextNode(
        visited ? "Beyond your Galaxy · explored on this trail" : "Beyond your Galaxy",
      ),
    );

    body.append(kicker, el("h2", "detail__title", candidate.name));
    body.append(
      el(
        "p",
        "detail__plays",
        `Connected to ${plural(candidate.supportCount, "artist")} in this region`,
      ),
    );

    const link = el("p", "detail__links");
    const anchor = el("a", undefined, "Find on Spotify ↗");
    anchor.href = listenUrl(candidate.name);
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    link.append(anchor);
    body.append(link);

    if (options.onExplore) {
      const explore = el("button", "detail__explore", "Explore this artist →");
      explore.type = "button";
      explore.title = `Open the artists around ${candidate.name}`;
      explore.addEventListener("click", () => options.onExplore!(candidate.name));
      body.append(explore);
    }

    body.append(el("p", "detail__near-head", "Strongest links"));
    const list = el("ul", "detail__near");
    for (const l of candidate.links.slice(0, 5)) {
      const other = byId.get(l.artistId);
      if (!other) continue;
      const li = el("li");
      const btn = el("button", "near");
      btn.type = "button";
      const bar = el("span", "near__bar");
      bar.setAttribute("aria-hidden", "true");
      const fill = el("span", "near__fill");
      fill.style.width = `${Math.round(clamp(l.match, 0.04, 1) * 100)}%`;
      fill.style.background = colorOf(other);
      bar.append(fill);
      btn.append(
        el("span", "near__name", other.name),
        bar,
        el("span", "near__score", `${Math.round(l.match * 100)}%`),
      );
      btn.setAttribute(
        "aria-label",
        `${other.name}, in your Galaxy, similarity ${Math.round(l.match * 100)} per cent — show on the map`,
      );
      btn.addEventListener("click", () => select(other, { fly: true }));
      li.append(btn);
      list.append(li);
    }
    body.append(list);
    body.append(
      el(
        "p",
        "detail__why",
        "This artist is not on your map. It is here because the artists " +
          "above it — which are — point at it in ListenBrainz's similarity data.",
      ),
    );

    detail.append(close, art, body);
    detail.scrollTop = 0;
    announce(
      `${candidate.name}, beyond your Galaxy, connected to ` +
        `${plural(candidate.supportCount, "artist")} in this region.`,
    );
  }

  /* ── caption + method note (REQ-3) ──────────────────────────────── */

  const captionScope = $<HTMLParagraphElement>("caption-scope");
  const captionState = $<HTMLSpanElement>("caption-asof");
  captionScope.textContent = meta.description;
  $<HTMLElement>("about-scope").textContent = meta.description;
  /** The live status line: what the map is still waiting for. */
  function setStatus(text: string) {
    status = text;
    // Another view may be loading over this one, with the line to itself.
    if (!stage.dataset.busy) captionState.textContent = text;
  }
  let status = "";
  status = "Looking up the artists…";
  captionState.textContent = status;

  const aboutToggle = $<HTMLButtonElement>("about-toggle");
  const about = $<HTMLElement>("about");
  aboutToggle.addEventListener("click", () => {
    const open = aboutToggle.getAttribute("aria-expanded") === "true";
    aboutToggle.setAttribute("aria-expanded", open ? "false" : "true");
    about.hidden = open;
    if (!open) about.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, { signal });

  /* ── settling ────────────────────────────────────────────────────
     While the layout is still moving the map re-frames itself, so the
     visitor watches it organise rather than watching it wander off the
     edge. The moment they touch it, it is theirs and it stops.          */

  let settling = false;
  /** Set once the timeline takes over positions; the simulation stops. */
  let frozen = false;
  const settledCallbacks: (() => void)[] = [];

  function stopFollowing() {
    following = false;
    onRegion = false;
  }
  canvas.addEventListener("pointerdown", stopFollowing, { signal });
  canvas.addEventListener("wheel", stopFollowing, { passive: true, signal });

  function settleFrame() {
    // While an exploration overlay has the stage, this map is never drawn
    // (EXP-REQ-19) — but without this check the layout would keep quietly
    // stepping and redrawing underneath it regardless, a second animation
    // loop competing with Exploration Mode's own for every frame of main
    // thread it can get (review — "stuttering in the animation"). Picks up
    // again, mid-cooldown, the moment the map is no longer dormant.
    if (!settling || dead || dormant) return;
    layout.step(LAYOUT_BUDGET_MS);
    layout.centre();
    syncPositions();
    measure();
    computeHome();
    if (following) {
      view.cx = home.cx;
      view.cy = home.cy;
      view.scale = home.scale;
    }
    draw();
    if (layout.settled) {
      settling = false;
      reprioritise();
      if (focusCluster) {
        // A region opened while the map was still moving was framed, and its
        // frontier placed, around where its artists were at the time.
        const members = membersOf(focusCluster);
        const region = regionOf(members);
        if (onRegion && !selected && !selectedFrontier) frameRegion(region);
        void loadFrontier(focusCluster, members, region);
      }
      // §20 — the reference layout is now the timeline's fixed geography.
      const waiting = settledCallbacks.splice(0);
      for (const fn of waiting) fn();
    } else {
      requestAnimationFrame(settleFrame);
    }
  }

  function nudge() {
    if (settling || frozen || dead) return;
    settling = true;
    requestAnimationFrame(settleFrame);
  }

  /* ── what start() feeds in as the build progresses ───────────────── */

  const view_: MapView = {
    setEdges(edges, done, total) {
      // Re-seed from the graph's own shape the first time it is worth it:
      // MDS gives the global arrangement that the force pass then refines.
      if (!seeded && done >= total) {
        seeded = true;
        const adj = adjacency(artists.length, edges);
        layout.reset(mdsSeed(artists.length, adj), radii);
      }
      layout.setEdges(edges);
      nudge();
      setStatus(
        done < total
          ? `Placing artists — ${done} of ${total}`
          : "Settling…",
      );
    },

    setClusters(next) {
      clusters = next;
      // The groups are the same groups — only their names improved — so a
      // focused region stays focused rather than snapping back out.
      if (focusCluster) {
        focusCluster = clusters[focusCluster.id] ?? null;
        if (focusCluster) renderClusterPanel(focusCluster, membersOf(focusCluster));
      }
      renderLegend();
      if (selected) renderDetail(selected);
      rebuildA11yLabels();
      draw();
    },

    refreshArtist(id) {
      if (selected && selected.id === id) renderDetail(selected);
      draw();
    },

    finish(failed) {
      const cached = cache.summary();
      setStatus(
        `${meta.title} · ${plural(artists.length, "artist")}` +
          (failed ? ` · ${failed} not looked up` : "") +
          (cached ? ` · ${cached}` : ""),
      );
      nudge();
    },

    get count() {
      return artists.length;
    },

    get selection() {
      return selected;
    },

    openArtist(name) {
      const a = artists.find((x) => norm(x.name) === norm(name));
      if (a && a.r > 0 && !selected && !selectedFrontier) select(a);
    },

    /* ── exploration hooks (EXP §5, §14) ──────────────────────────── */

    focusCluster(id) {
      enterCluster(id === null ? null : (clusters[id] ?? null));
    },

    get clusterFocus() {
      return focusCluster;
    },

    get galaxyArtists() {
      return artists;
    },

    get galaxyClusters() {
      return clusters;
    },

    screenPositionOf(name) {
      const key = norm(name);
      const a = artists.find((x) => norm(x.name) === key);
      if (!a) return null;
      return { x: toScreenX(a.x), y: toScreenY(a.y), r: a.r * SWELL * view.scale };
    },

    /**
     * An exploration overlay has the stage. The map is left exactly as it
     * is — same region focused, same viewport — because that is what it
     * has to be when the visitor comes back (EXP-REQ-19).
     */
    setDormant(on) {
      if (dormant === on) return;
      dormant = on;
      if (on) {
        setHover(null);
        setFrontierHover(null);
        stopAnimation();
      } else {
        if (settling) requestAnimationFrame(settleFrame);
        draw();
      }
    },

    markExplored(name) {
      explored.add(norm(name));
      if (selectedFrontier) renderFrontierDetail(selectedFrontier);
      draw();
    },

    redraw: draw,

    remeasure() {
      measure();
      computeHome();
      draw();
    },

    refit() {
      if (!following) return;
      view.cx = home.cx;
      view.cy = home.cy;
      view.scale = home.scale;
      draw();
      reprioritise();
    },

    onSettled(fn) {
      if (layout.settled && !settling) fn();
      else settledCallbacks.push(fn);
    },

    basePositions() {
      return layout.pos.map((p) => ({ x: p.x, y: p.y }));
    },

    stopLayout() {
      frozen = true;
      settling = false;
    },

    refreshDetail() {
      if (selected) renderDetail(selected);
      rebuildA11yLabels();
    },

    setCaptionScope(text) {
      captionScope.textContent = text;
      $<HTMLElement>("about-scope").textContent = text;
    },

    setStatus,

    restoreStatus() {
      captionState.textContent = status;
    },

    /**
     * Everything this map holds on to, released — so switching period or
     * entering the timeline replaces the map rather than layering a second
     * one on top of the same buttons.
     */
    destroy() {
      dead = true;
      frozen = true;
      settling = false;
      life.abort();
      observer.disconnect();
      stopAnimation();
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      queue = [];
      queued.clear();
      images.clear();
      a11yButtons.clear();
      matches = null;
      widths.clear();
      frontier = [];
      frontierImages.clear();
      legendButtons.clear();
      finder.close();
      if (owner !== mine) return; // a successor already owns the page
      clusterPanel.hidden = true;
      clusterPanel.replaceChildren();
      delete stage.dataset.detail;
      a11yList.replaceChildren();
      detail.hidden = true;
      detail.replaceChildren();
      legend.hidden = true;
      legendList.replaceChildren();
      tip.hidden = true;
      search.value = "";
    },
  };
  let seeded = false;

  /* ── go ─────────────────────────────────────────────────────────── */

  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  window.addEventListener(
    "orientationchange",
    () => window.setTimeout(resize, 200),
    { signal },
  );

  resize();
  stage.dataset.state = "ready";
  veil.hidden = true;
  canvas.style.cursor = "grab";
  nudge();
  // Something typed while this map was loading was answered by the last one.
  // Its list closes when it is retired, which happens right after this.
  queueMicrotask(() => {
    if (!dead) finder.rerun();
  });

  return view_;
}
