/**
 * Cutting a listening history into calendar years or months.
 *
 * Every play carries its own date, so a frame is exactly what was played in
 * it. Dates are read as UTC, which is how Spotify writes them. Nothing here
 * knows anything about canvases, layouts or animation (§51).
 */
import { firstPlay, lastPlay, type Library } from "./library.ts";

export type Resolution = "year" | "month";

export interface TemporalFrame {
  /** "2024", or "2024-08". */
  id: string;
  label: string;
  totalPlays: number;
  /** Artist name → plays in this frame. */
  artists: Map<string, number>;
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

/** "12 March 2026". */
export function dayLabel(seconds: number): string {
  const d = new Date(seconds * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export const resolutionOf = (id: string | null): Resolution =>
  id && id.includes("-") ? "month" : "year";

/** The frame a moment (unix seconds) falls in. */
export function frameIdOf(seconds: number, resolution: Resolution): string {
  const at = new Date(seconds * 1000);
  const year = at.getUTCFullYear();
  if (resolution === "year") return String(year);
  return `${year}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * The frame to open for a requested one, out of those that exist.
 *
 * A link can name a year from before the history starts, and switching from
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

/**
 * The latest month of a year with enough in it to look at. A history often
 * stops a few days into a month, which would open on a nearly empty map.
 */
export function monthToOpen(lib: Library, year: string, least: number): string {
  const months = [...historyFrames(lib, "month").values()].filter((f) => f.id.startsWith(year));
  const lively = months.filter((f) => f.artists.size >= least);
  return (lively.at(-1) ?? months.at(-1))?.id ?? `${year}-12`;
}

/**
 * Every frame from the first play to the last, oldest first. A quiet year in
 * the middle is a frame like any other, with nothing in it.
 */
export function historyFrames(
  lib: Library,
  resolution: Resolution,
): Map<string, TemporalFrame> {
  const frames = new Map<string, TemporalFrame>();
  if (!lib.at.length) return frames;

  const starts: { id: string; from: number }[] = [];
  const first = new Date(firstPlay(lib) * 1000);
  let year = first.getUTCFullYear();
  let month = resolution === "month" ? first.getUTCMonth() : 0;
  for (;;) {
    const from = Date.UTC(year, month) / 1000;
    if (from > lastPlay(lib)) break;
    const id = frameIdOf(from, resolution);
    starts.push({ id, from });
    frames.set(id, { id, label: frameLabel(id), totalPlays: 0, artists: new Map() });
    if (resolution === "month") month++;
    else year++;
  }

  // Plays are in order, so one pass with a moving frame is enough.
  const plays = new Uint32Array(lib.artists.length);
  let play = 0;
  starts.forEach(({ id }, i) => {
    const until = starts[i + 1]?.from ?? Infinity;
    const frame = frames.get(id)!;
    plays.fill(0);
    for (; play < lib.at.length && lib.at[play] < until; play++) {
      plays[lib.trackArtist[lib.track[play]]]++;
      frame.totalPlays++;
    }
    plays.forEach((n, a) => {
      if (n) frame.artists.set(lib.artists[a], n);
    });
  });
  return frames;
}
