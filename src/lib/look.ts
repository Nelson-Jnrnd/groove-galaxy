/**
 * What the canvases are painted with. The page around them has the same
 * colours as custom properties, in styles/global.css.
 */

/** Red, green and blue, for use inside `rgba()`. */
export const INK_RGB = "22, 26, 34";
const GROUND_RGB = "242, 244, 247";

export const GROUND = "#f2f4f7";
export const INK = "#161a22";
export const SOFT = "#465063";
export const PANEL = "#ffffff";
export const ACCENT = "#2b59d9";
/** Behind a name, so that it reads on top of anything. */
export const HALO = `rgba(${GROUND_RGB}, 0.92)`;
/** An artist who belongs to no group, or whose group doesn't matter here. */
export const UNCLUSTERED = "#8b94a4";
/** The one colour "new to you" gets. */
export const FRESH = "#15803d";
export const freshA = (alpha: number) => `rgba(21, 128, 61, ${alpha})`;
export const inkA = (alpha: number) => `rgba(${INK_RGB}, ${alpha})`;

export const FONT = `"Figtree", system-ui, sans-serif`;

/** Clear on the pale ground, neighbours far apart, assigned by group size (OQ-8). */
export const PALETTE = [
  "#d98a00", "#12915b", "#2b6fe0", "#dd3f73", "#7a4fd8", "#e0601c",
  "#0b8f98", "#8c7440", "#5f8f14", "#c53030", "#4a7fb5", "#a552c0",
];

const channels = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** A `share` of one colour laid over another. Both as `#rrggbb`. */
export function mix(over: string, under: string, share: number): string {
  const [a, b] = [channels(over), channels(under)];
  const part = (i: number) =>
    Math.round(b[i] + (a[i] - b[i]) * share).toString(16).padStart(2, "0");
  return `#${part(0)}${part(1)}${part(2)}`;
}

/** The ground a group stands on. */
export const zoneColor = (color: string, strength = 1) => mix(color, GROUND, 0.27 * strength);
/** The plate a group's name is written on: dark enough for white letters. */
export const plateColor = (color: string) => mix(color, INK, 0.74);
