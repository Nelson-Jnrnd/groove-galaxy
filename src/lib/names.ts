/** Two spellings of a name that mean the same artist come out the same. */
export const norm = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    // Alvaro Diaz is Álvaro Díaz. Only in Latin script: in Japanese the same
    // marks make another letter.
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010\u2011]/g, "-")
    .trim();

/** Latin renderings of names in other scripts, for showing and nothing else. */
const latin = new Map<string, string>();

export function rememberLatin(name: string, rendering: string | undefined) {
  if (rendering) latin.set(norm(name), rendering);
}

/** The name to show to somebody who may not read the script it is in. */
export const readable = (name: string) => latin.get(norm(name)) ?? name;

const isLatin = (name: string) => /\p{Script=Latin}/u.test(name);
/** "Чайковский", but not "!!!" or "1995". */
export const needsLatin = (name: string) => /\p{L}/u.test(name) && !isLatin(name);

/**
 * MusicBrainz files artists under a name to sort by, which is in Latin
 * letters whatever the name is in: "Yamashita, Tatsuro".
 */
export function latinOf(artist: { "sort-name"?: unknown; type?: unknown }): string {
  const sort = String(artist["sort-name"] ?? "");
  if (!isLatin(sort)) return "";
  const [last, first, ...more] = sort.split(", ");
  // A band is filed as it is written, and several people are left alone.
  return first && !more.length && artist.type !== "Group" ? `${first} ${last}` : sort;
}
