/** Small libraries to test with. */
import { LibraryBuilder, type Library } from "../src/lib/library.ts";

export const seconds = (iso: string) => Date.parse(iso) / 1000;

export function libraryOf(
  plays: [when: string, artist: string, track?: string][],
): Library {
  const builder = new LibraryBuilder();
  for (const [when, artist, track = "a song"] of plays) {
    builder.add({ at: seconds(when), artist, track });
  }
  return builder.build();
}
