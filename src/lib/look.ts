/**
 * What the map is painted with, like a printed poster: flat vivid colours,
 * black, white, and one very big narrow typeface. The page around it has the
 * same colours as custom properties, in styles/global.css.
 */
export const GROUND = "#ffffff";
export const INK = "#000000";
export const SOFT = "#3d3d3d";
export const PANEL = "#ffffff";
/** An artist who belongs to no group, or whose group doesn't matter here. */
export const UNCLUSTERED = "#8a8a8a";
/** The one colour "new to you" gets. */
export const FRESH = "#0a7a3d";
export const FONT = '"Sofia Sans", system-ui, sans-serif';
/** For names that have to be read from afar. */
export const BIG_FONT = '"Sofia Sans Extra Condensed", "Sofia Sans", system-ui, sans-serif';

/** Black reads on every one of them; assigned by group size (OQ-8). */
export const PALETTE = [
  "#ffb400", "#00b36b", "#4a93ff", "#ff77a8", "#ae92ff", "#ff7033",
  "#1cc4ca", "#cfa95e", "#a0cf30", "#f5564c", "#86b9ea", "#dc8cf2",
];

const channels = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const alphaOf = (hex: string, alpha: number) => `rgba(${channels(hex).join(", ")}, ${alpha})`;
export const freshA = (alpha: number) => alphaOf(FRESH, alpha);
export const inkA = (alpha: number) => alphaOf(INK, alpha);

/** A `share` of one colour laid over another. Both as `#rrggbb`. */
export function mix(over: string, under: string, share: number): string {
  const [a, b] = [channels(over), channels(under)];
  const part = (i: number) =>
    Math.round(b[i] + (a[i] - b[i]) * share).toString(16).padStart(2, "0");
  return `#${part(0)}${part(1)}${part(2)}`;
}

/** The ground a group stands on. */
export const zoneColor = (color: string, strength = 1) => mix(color, GROUND, strength);
