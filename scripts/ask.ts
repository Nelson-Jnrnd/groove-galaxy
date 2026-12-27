/**
 * Asking MusicBrainz and ListenBrainz on behalf of the build scripts, which
 * can wait far longer for an answer than a page can. Every answer is kept in
 * the temporary folder, so a second run only asks what is missing.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CACHE = join(tmpdir(), "genres-cache");
mkdirSync(CACHE, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function ask(url: string, body?: unknown, tries = 60): Promise<any> {
  const key = createHash("sha1").update(url + JSON.stringify(body ?? "")).digest("hex");
  const file = join(CACHE, `${key}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const wait = url.includes("musicbrainz.org") ? 1200 : 100;
  for (let attempt = 0; attempt < tries; attempt++) {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(60000),
      headers: {
        "User-Agent": "groove-galaxy-genres/1.0",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    }).catch(() => null);
    const text = res?.ok ? await res.text().catch(() => "") : "";
    // Asked one after the other, so this also keeps to the rate allowed.
    await sleep(text ? wait : Math.min(wait + 500 * attempt, 4000));
    try {
      const answer = JSON.parse(text);
      writeFileSync(file, text);
      return answer;
    } catch {
      // Cut off, or an apology instead of an answer.
    }
  }
  throw new Error(`No answer from ${url}`);
}

/** The same question src/lib/artists.ts asks. */
const ALGORITHM =
  "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30";

/** Who gets played in the same sittings as an artist, as ListenBrainz puts it. */
export const similarTo = (id: string, tries?: number) =>
  ask(
    "https://labs.api.listenbrainz.org/similar-artists/json",
    [{ artist_mbids: [id], algorithm: ALGORITHM }],
    tries,
  );
