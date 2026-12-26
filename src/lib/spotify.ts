/**
 * Reading the listening history Spotify hands out on request.
 *
 * There are two versions of it. "Extended streaming history" has every play
 * since the account was opened; "Account data" has the last year. Both are a
 * zip of JSON files, and either the zip or the files in it can be given.
 */
import { LibraryBuilder, type Library } from "./library.ts";
import { isZip, readZip, ZipError } from "./zip.ts";

/** What went wrong, in words meant for the visitor. */
export class ImportError extends Error {}

/** A play counts from thirty seconds on, which is Spotify's own rule. */
const MIN_PLAYED_MS = 30_000;

/** Not an artist: what Spotify files compilations under. */
const NOBODY = /^(various artists|unknown artist)$/i;

interface Row {
  // Extended streaming history
  ts?: unknown;
  ms_played?: unknown;
  master_metadata_track_name?: unknown;
  master_metadata_album_artist_name?: unknown;
  // Account data
  endTime?: unknown;
  msPlayed?: unknown;
  artistName?: unknown;
  trackName?: unknown;
}

interface Heard {
  at: number;
  ms: number;
  artist: string;
  track: string;
}

/** One entry of either format, or null when it isn't a song that was heard. */
export function readRow(row: Row): (Heard & { extended: boolean }) | null {
  const extended = typeof row.ts === "string";
  const when = extended ? (row.ts as string) : row.endTime;
  const artist = extended ? row.master_metadata_album_artist_name : row.artistName;
  const track = extended ? row.master_metadata_track_name : row.trackName;
  const ms = Number(extended ? row.ms_played : row.msPlayed);
  // Podcasts and audiobooks have no track; videos and local files may not.
  if (typeof when !== "string" || typeof artist !== "string" || typeof track !== "string") {
    return null;
  }
  if (!(ms >= MIN_PLAYED_MS) || !artist.trim() || !track.trim()) return null;
  if (NOBODY.test(artist.trim())) return null;
  // "2023-04-01 17:05" is UTC as well, it just doesn't say so.
  const at = Date.parse(extended ? when : `${when.replace(" ", "T")}Z`) / 1000;
  if (!(at > 0)) return null;
  return { at: Math.floor(at), ms, artist: artist.trim(), track: track.trim(), extended };
}

/**
 * Put the plays of any number of files together.
 *
 * The same file is easily given twice, and the two versions cover the same
 * last year. An identical entry counts once, and where the extended history
 * reaches, it is the only one listened to.
 */
export class HistoryReader {
  private readonly seen = new Set<string>();
  private readonly full: Heard[] = [];
  private readonly recent: Heard[] = [];

  /** Whether the file was a listening history at all. */
  read(json: unknown): boolean {
    if (!Array.isArray(json)) return false;
    let recognised = false;
    for (const row of json as Row[]) {
      if (!row || typeof row !== "object") continue;
      if ("ts" in row || "endTime" in row) recognised = true;
      const heard = readRow(row);
      if (!heard) continue;
      const key = `${heard.at}|${heard.ms}|${heard.artist}|${heard.track}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      (heard.extended ? this.full : this.recent).push(heard);
    }
    return recognised;
  }

  build(): Library {
    let from = Infinity;
    let to = -Infinity;
    for (const { at } of this.full) {
      from = Math.min(from, at);
      to = Math.max(to, at);
    }
    const library = new LibraryBuilder();
    for (const heard of this.full) library.add(heard);
    for (const heard of this.recent) {
      if (heard.at < from || heard.at > to) library.add(heard);
    }
    return library.build();
  }
}

interface Part {
  name: string;
  text: () => Promise<string>;
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The files inside an archive worth opening. The rest is never unpacked. */
export const isHistoryFile = (path: string) =>
  /^(streaming_?history|endsong).*\.json$/i.test(baseName(path)) &&
  !/video|podcast|audiobook/i.test(baseName(path));

/** Read whatever the visitor picked, reporting how far along it is. */
export async function importFiles(
  files: File[],
  onProgress: (done: number, total: number) => void = () => {},
): Promise<Library> {
  const parts: Part[] = [];
  let archives = 0;
  for (const file of files) {
    if (await isZip(file)) {
      archives++;
      const entries = await readZip(file).catch((err: unknown) => {
        throw new ImportError(
          err instanceof ZipError ? err.message : "The archive couldn't be read.",
        );
      });
      parts.push(...entries.filter((e) => isHistoryFile(e.name)));
    } else if (/\.zip$/i.test(file.name)) {
      throw new ImportError("The archive is damaged. Try downloading it from Spotify again.");
    } else if (/\.json$/i.test(file.name)) {
      parts.push({ name: file.name, text: () => file.text() });
    }
  }
  if (!parts.length) {
    throw new ImportError(
      archives
        ? "There is no listening history in this archive. When asking Spotify for it, tick “Extended streaming history”."
        : "Choose the .zip Spotify sent you, or the .json files inside it.",
    );
  }

  const reader = new HistoryReader();
  let recognised = false;
  for (const [i, part] of parts.entries()) {
    onProgress(i, parts.length);
    // Leaves the page a moment to show that.
    await new Promise((next) => setTimeout(next));
    let json: unknown;
    try {
      json = JSON.parse(await part.text());
    } catch (err) {
      throw new ImportError(
        err instanceof ZipError
          ? err.message
          : `${baseName(part.name)} is damaged. Try downloading it from Spotify again.`,
      );
    }
    if (reader.read(json)) recognised = true;
  }
  onProgress(parts.length, parts.length);
  if (!recognised) {
    throw new ImportError(
      "These files aren't a listening history. The right ones are called “Streaming_History_Audio_…”.",
    );
  }
  const library = reader.build();
  if (!library.at.length) {
    throw new ImportError("There is no music in this history, only entries without a song.");
  }
  return library;
}
