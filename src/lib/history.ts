/**
 * Reconstructing an account's listening history from Last.fm's weekly charts.
 *
 * `user.getTopArtists` only knows rolling windows — "last 3 months" — so it
 * cannot answer "what did 2019 sound like". The weekly chart API can: it
 * hands back one artist chart per week, all the way back to the account's
 * first scrobble. This module turns that stream of weeks into the calendar
 * frames the timeline moves through, and nothing here knows anything about
 * canvases, layouts or animation (§51).
 *
 * The one honesty problem is that weeks straddle calendar boundaries, and a
 * weekly total cannot truthfully be split across the days inside it. So each
 * week is attributed whole, to the calendar period containing its midpoint
 * (TE-REQ-1). It is deterministic, it is symmetric — a week gives away as
 * often as it takes — and it is disclosed in the method note (TE-REQ-2).
 */
import * as cache from "./cache.ts";
import * as api from "./lastfm.ts";
import type { ChartWeek, TopArtist } from "./lastfm.ts";

export type Resolution = "year" | "month";

export interface TemporalFrame {
  /** "2024", or "2024-08" once monthly resolution ships (TE-REQ-4). */
  id: string;
  label: string;
  /** Unix seconds spanned by the weeks actually attributed here. */
  from: number;
  to: number;
  totalPlays: number;
  /** Artist name → plays attributed to this frame. */
  artists: Map<string, number>;
  /** Artist name → their Last.fm page, so the detail panel can still link. */
  urls: Map<string, string>;
  /** Every week attributed here was fetched successfully (TE-REQ-36). */
  complete: boolean;
  weeks: number;
  /** Weeks belonging to this frame whose chart could not be read. */
  missing: number;
}

/** The midpoint of a chart interval, in unix seconds. */
export const midpoint = (week: ChartWeek): number =>
  Math.floor((week.from + week.to) / 2);

/**
 * Which calendar frame a week belongs to: the one containing its midpoint.
 *
 * A chart covering 29 Dec 2024 → 5 Jan 2025 has its midpoint on 1 Jan, so
 * the whole week counts as 2025.
 */
export function frameIdOf(week: ChartWeek, resolution: Resolution): string {
  const at = new Date(midpoint(week) * 1000);
  const year = at.getUTCFullYear();
  if (resolution === "year") return String(year);
  return `${year}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function frameLabel(id: string): string {
  const [year, month] = id.split("-");
  return month ? `${MONTHS[Number(month) - 1]} ${year}` : year;
}

/** The same, short enough for a row of eighty-odd buttons: "Aug 24". */
export function frameShort(id: string): string {
  const [year, month] = id.split("-");
  return month ? `${MONTHS[Number(month) - 1].slice(0, 3)} ${year.slice(2)}` : year;
}

export const resolutionOf = (id: string | null): Resolution =>
  id && id.includes("-") ? "month" : "year";

/**
 * The frame to open for a requested one, out of those that exist.
 *
 * A link can name a year from before the account existed, and switching from
 * years to months asks for a month nobody chose. Both mean "around here", so
 * the closest frame is the answer. `ids` is oldest first; a tie goes to the
 * later frame.
 */
export function nearestFrame(ids: string[], wanted: string): string | null {
  const months = (id: string) => {
    const [year, month] = id.split("-").map(Number);
    return year * 12 + (month || 1);
  };
  let best: string | null = null;
  let distance = Infinity;
  for (const id of ids) {
    const d = Math.abs(months(id) - months(wanted));
    if (d <= distance) {
      best = id;
      distance = d;
    }
  }
  return best;
}

/** Group the account's weeks into frames, oldest frame first. */
export function groupWeeks(
  weeks: ChartWeek[],
  resolution: Resolution,
): Map<string, ChartWeek[]> {
  const byFrame = new Map<string, ChartWeek[]>();
  for (const week of [...weeks].sort((a, b) => a.from - b.from)) {
    const id = frameIdOf(week, resolution);
    const bucket = byFrame.get(id);
    if (bucket) bucket.push(week);
    else byFrame.set(id, [week]);
  }
  return new Map([...byFrame].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

/** A week that was fetched, or one that failed and left a hole. */
export interface WeekChart {
  week: ChartWeek;
  artists: TopArtist[] | null;
}

/**
 * Fold a frame's weeks into one artist → plays table.
 *
 * Repeated appearances of an artist across the weeks add up, which is the
 * whole point: a year is a sum of its weeks. A week whose chart is missing
 * leaves the frame marked incomplete rather than silently short (TE-REQ-35 /
 * TE-REQ-36) — the numbers stay truthful about being partial.
 */
export function aggregateFrame(id: string, charts: WeekChart[]): TemporalFrame {
  const artists = new Map<string, number>();
  const urls = new Map<string, string>();
  let totalPlays = 0;
  let missing = 0;
  let from = Infinity;
  let to = -Infinity;

  for (const { week, artists: list } of charts) {
    from = Math.min(from, week.from);
    to = Math.max(to, week.to);
    if (!list) {
      missing++;
      continue;
    }
    for (const a of list) {
      if (!a.name || a.plays <= 0) continue;
      artists.set(a.name, (artists.get(a.name) || 0) + a.plays);
      if (a.url && !urls.has(a.name)) urls.set(a.name, a.url);
      totalPlays += a.plays;
    }
  }

  return {
    id,
    label: frameLabel(id),
    from: Number.isFinite(from) ? from : 0,
    to: Number.isFinite(to) ? to : 0,
    totalPlays,
    artists,
    urls,
    complete: missing === 0,
    weeks: charts.length,
    missing,
  };
}

/**
 * A finished year is as immutable as the weeks inside it, so it is worth
 * keeping as one entry rather than re-reading and re-summing fifty-two.
 *
 * The key names the exact weeks that produced it: if the set of weeks the
 * timeline considers ever changes — a different resolution, or a first
 * scrobble that moves — the old aggregate simply doesn't match and is not
 * used.
 */
export function frameKey(
  user: string,
  resolution: Resolution,
  id: string,
  weeks: ChartWeek[],
): string {
  const from = weeks.length ? weeks[0].from : 0;
  const to = weeks.length ? weeks[weeks.length - 1].to : 0;
  return `${user}|${resolution}|${id}|${weeks.length}|${from}-${to}`;
}

/**
 * Can this frame be kept forever? Only if every week in it was read and
 * every week in it is over — a year still being scrobbled into is a moving
 * target, and a frame with a hole in it must not be mistaken later for a
 * complete count (TE-REQ-36).
 */
export function isSettled(frame: TemporalFrame, now = Date.now()): boolean {
  return frame.complete && frame.to * 1000 < now;
}

/* ─── fetching, progressively ────────────────────────────────────────── */

export interface HistoryEvents {
  /** The account's frames are known — draw the timeline shell (§34.3). */
  onFrames?: (ids: string[]) => void;
  /** One frame's weekly charts have all been read (or failed). */
  onFrame?: (frame: TemporalFrame, loaded: number, total: number) => void;
}

/**
 * The order frames are fetched in: the one being looked at, then outwards
 * from it, so the visitor can read the selected year while the rest of the
 * decade is still arriving (§34).
 */
export function loadOrder(ids: string[], selected: string): string[] {
  const start = Math.max(ids.indexOf(selected), 0);
  const order: string[] = [];
  for (let d = 0; d < ids.length; d++) {
    if (d === 0) order.push(ids[start]);
    else {
      if (ids[start + d]) order.push(ids[start + d]);
      if (ids[start - d]) order.push(ids[start - d]);
    }
  }
  return order;
}

/**
 * Read an account's whole history at the given resolution.
 *
 * Only ever called once the visitor has explicitly entered temporal mode
 * (TE-REQ-20): this is a request per week of the account's life, and no
 * ordinary map load has any business spending that.
 */
export async function loadHistory(
  user: string,
  {
    resolution = "year" as Resolution,
    selected,
    events = {} as HistoryEvents,
    cancelled = () => false,
  }: {
    resolution?: Resolution;
    selected?: string;
    events?: HistoryEvents;
    cancelled?: () => boolean;
  } = {},
): Promise<Map<string, TemporalFrame>> {
  // Two requests to learn where the listening starts, so that the hundreds
  // of weeks before it are never asked for at all.
  const [listed, first] = await Promise.all([
    api.weeklyChartList(user),
    api.firstScrobble(user).catch(() => 0),
  ]);
  const weeks = api.weeksSince(listed, first);
  const grouped = groupWeeks(weeks, resolution);
  const ids = [...grouped.keys()];
  events.onFrames?.(ids);

  const frames = new Map<string, TemporalFrame>();
  const order = loadOrder(ids, selected && grouped.has(selected) ? selected : ids[ids.length - 1]);
  let loaded = 0;

  for (const id of order) {
    if (cancelled()) break;
    const weeksHere = grouped.get(id)!;
    const key = frameKey(user, resolution, id, weeksHere);

    // A year that has already been added up needs neither its weeks nor the
    // arithmetic again (TE-REQ-19).
    const hit = await cache.get<TemporalFrame>("frame", key);
    if (hit) {
      frames.set(id, hit);
      loaded++;
      events.onFrame?.(hit, loaded, order.length);
      continue;
    }

    const charts = await Promise.all(
      weeksHere.map(async (week) => ({
        week,
        artists: await api
          .weeklyArtistChart(user, week)
          // One missing week is a hole in one frame, not the end of the
          // timeline (TE-REQ-35).
          .catch(() => null),
      })),
    );
    const frame = aggregateFrame(id, charts);
    if (isSettled(frame)) void cache.set("frame", key, frame);
    frames.set(id, frame);
    loaded++;
    events.onFrame?.(frame, loaded, order.length);
  }

  return new Map([...frames].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}
