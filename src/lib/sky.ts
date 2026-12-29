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
  { name: "metal & punk", color: "#ff7033", genres: ["heavy metal", "punk", "metalcore", "black metal", "death metal", "grunge"] },
  { name: "rock", color: "#ffb400", genres: ["rock", "indie rock", "alternative rock", "psychedelic rock", "post-punk", "progressive rock", "shoegaze"] },
  { name: "pop", color: "#ff77a8", genres: ["pop", "synth-pop", "indie pop", "dream pop", "k-pop", "city pop"] },
  { name: "electronic", color: "#4a93ff", genres: ["electronic", "house", "techno", "drum and bass", "french house", "dubstep", "synthwave"] },
  { name: "ambient & classical", color: "#1cc4ca", genres: ["ambient", "classical", "modern classical", "post-rock", "trip hop"] },
  { name: "jazz & latin", color: "#00b36b", genres: ["jazz", "blues", "bossa nova", "jazz fusion", "salsa"] },
  { name: "soul & funk", color: "#cfa95e", genres: ["soul", "funk", "contemporary r&b", "disco"] },
  { name: "hip hop", color: "#ae92ff", genres: ["hip hop", "trap", "french rap", "reggaeton"] },
  { name: "folk & world", color: "#a0cf30", genres: ["folk", "reggae", "country", "afrobeat", "chanson française", "indie folk", "dub"] },
];

/** A stable hue for any style: the same one, the same hue, always. */
function hueOf(style: string): number {
  let h = 2166136261;
  for (let i = 0; i < style.length; i++) {
    h ^= style.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 4294967296) * 360;
}

/** The colour a genre is drawn in when it is a place of its own. */
export const genreColor = (genre: Pick<Genre, "name">) =>
  SKY.find((c) => c.genres.includes(genre.name))?.color ??
  `hsl(${hueOf(genre.name).toFixed(0)}, 70%, 62%)`;

/** Where a style goes that no family claims. */
export const MORE = "other styles";
const WORDS: [RegExp, string][] = [
  [/metal|punk|hardcore|grunge/, "metal & punk"],
  [/hip hop|rap|trap|grime/, "hip hop"],
  [/house|techno|electro|garage(?! rock)|dubstep|bass|edm|trance|synthwave|dance(?!-pop)|idm|breakbeat|downtempo/, "electronic"],
  [/soul|funk|r&b|disco|motown/, "soul & funk"],
  [/jazz|bop|blues|bossa|latin|salsa|swing/, "jazz & latin"],
  [/ambient|classical|minimal|drone|post-rock|soundtrack|new age/, "ambient & classical"],
  [/folk|reggae|country|afro|world|chanson|singer|dub|americana/, "folk & world"],
  [/rock|shoegaze|new wave|alternative|indie/, "rock"],
  [/pop/, "pop"],
];

/**
 * The family any style belongs to, so that a page has a few colours that keep
 * their meaning instead of one for each of a thousand tags.
 */
export function familyOf(style: string | undefined): string {
  if (!style) return MORE;
  const own = SKY.find((f) => f.name === style || f.genres.includes(style));
  return own?.name ?? WORDS.find(([words]) => words.test(style))?.[1] ?? MORE;
}
/** A family's colour, which is that of its star. */
export const familyColor = (family: string) =>
  SKY.find((f) => f.name === family)?.color ?? "#d2d2d2";
