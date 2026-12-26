/** Two spellings of a name that mean the same artist come out the same. */
export const norm = (name: string) =>
  name.toLowerCase().normalize("NFKD").trim();
