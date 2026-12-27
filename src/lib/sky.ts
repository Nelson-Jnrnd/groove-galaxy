/**
 * The sky an exploration starts from: which genres are offered at a glance,
 * in which part of the sky, in which colour.
 *
 * These are places to begin, not a claim about how music is divided. Every
 * other genre is found by typing it.
 */
import type { Genre } from "./genres.ts";

export interface Constellation {
  name: string;
  color: string;
  /** The broad one first: it is drawn bigger, and closer to the middle. */
  genres: string[];
}

/** Neighbours in this list are neighbours in the sky. */
export const SKY: Constellation[] = [
  { name: "metal & punk", color: "#d98b5f", genres: ["heavy metal", "punk", "metalcore", "black metal", "death metal", "grunge"] },
  { name: "rock", color: "#e3b23c", genres: ["rock", "indie rock", "alternative rock", "psychedelic rock", "post-punk", "progressive rock", "shoegaze"] },
  { name: "pop", color: "#c98a9b", genres: ["pop", "synth-pop", "indie pop", "dream pop", "k-pop", "city pop"] },
  { name: "electronic", color: "#6f9fd8", genres: ["electronic", "house", "techno", "drum and bass", "french house", "dubstep", "synthwave"] },
  { name: "ambient & classical", color: "#6fb8ad", genres: ["ambient", "classical", "modern classical", "post-rock", "trip hop"] },
  { name: "jazz & latin", color: "#5fa877", genres: ["jazz", "blues", "bossa nova", "jazz fusion", "salsa"] },
  { name: "soul & funk", color: "#b9a98a", genres: ["soul", "funk", "contemporary r&b", "disco"] },
  { name: "hip hop", color: "#9b8bd0", genres: ["hip hop", "trap", "french rap", "reggaeton"] },
  { name: "folk & world", color: "#a9b665", genres: ["folk", "reggae", "country", "afrobeat", "chanson française", "indie folk", "dub"] },
];

/** A stable hue for any style: the same one, the same hue, always. */
export function hueOf(style: string): number {
  let h = 2166136261;
  for (let i = 0; i < style.length; i++) {
    h ^= style.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 4294967296) * 360;
}

const FAMILY_HUES = new Map(
  SKY.flatMap(({ color, genres }) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    const top = Math.max(r, g, b);
    const span = top - Math.min(r, g, b);
    const sixth =
      top === r ? ((g - b) / span + 6) % 6 : top === g ? (b - r) / span + 2 : (r - g) / span + 4;
    return genres.map((genre) => [genre, sixth * 60] as const);
  }),
);

/** The hue of a genre's slice, which is that of its star if it has one. */
export const genreHue = (genre: string) => FAMILY_HUES.get(genre) ?? hueOf(genre);

/** The colour a genre is drawn in when it is a place of its own. */
export const genreColor = (genre: Pick<Genre, "name">) =>
  SKY.find((c) => c.genres.includes(genre.name))?.color ??
  `hsl(${hueOf(genre.name).toFixed(0)}, 45%, 62%)`;
