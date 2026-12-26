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
