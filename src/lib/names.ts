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
