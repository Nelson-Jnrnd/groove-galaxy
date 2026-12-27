/**
 * Asking ListenBrainz and MusicBrainz, and what happens when they don't
 * answer properly. There is no IndexedDB here, so every read reaches `fetch`.
 */
import test, { beforeEach, type TestContext } from "node:test";
import assert from "node:assert/strict";
import * as api from "../src/lib/artists.ts";

type Reply = object | Error | number;
type Request = { url: string; body: any };

/** Answer each request, and keep a list of them. Waits are skipped. */
function answers(t: TestContext, reply: (request: Request, n: number) => Reply) {
  const asked: Request[] = [];
  t.mock.method(globalThis, "setTimeout", (fn: () => void, ms: number) => {
    // Back-off runs at once; the request timeout never fires.
    if (ms < 15000) setImmediate(fn);
    return 0;
  });
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    const request = { url, body: init?.body ? JSON.parse(String(init.body)) : null };
    asked.push(request);
    const answer = reply(request, asked.length);
    if (answer instanceof Error) throw answer;
    if (typeof answer === "number") return new Response("oops", { status: answer });
    return new Response(JSON.stringify(answer));
  });
  return asked;
}

const seedOf = (name: string, id: string): api.Seed => ({
  name, id, tags: undefined as never, cover: "", similar: undefined as never,
});
const seed = (list: api.Seed[]) => api.use(api.namesFor(list));
const near = (artist_mbid: string, name: string, score: number) => ({ artist_mbid, name, score });

beforeEach(() => api.use(api.namesFor()));

test("an artist is recognised by who recorded their songs", async (t) => {
  const asked = answers(t, ({ url, body }) => {
    if (url.includes("acr-lookup")) {
      return body.map((q: any, index: number) => ({
        index,
        artist_credit_name: q.artist_credit_name,
        artist_mbids: [`id-${q.artist_credit_name}`],
        recording_mbid: "r",
      }));
    }
    return [near("id-Kavinsky", "Kavinsky", 50), near("x", "Else", 25)];
  });
  assert.deepEqual(await api.identify([
    { name: "Justice", tracks: ["Genesis"] },
    { name: "Kavinsky", tracks: ["Nightcall"] },
  ]), new Set());
  assert.equal(asked.length, 1, "one request for all of them");
  assert.deepEqual(await api.similar("Justice"), [
    { name: "Kavinsky", match: 1, id: "id-Kavinsky" },
    { name: "Else", match: 0.5, id: "x" },
  ]);
  assert.deepEqual(asked[1].body[0].artist_mbids, ["id-Justice"]);
});

test("a duet doesn't settle who somebody is; another song does", async (t) => {
  const asked = answers(t, ({ url, body }) => {
    if (!url.includes("acr-lookup")) return [];
    return body.map((q: any, index: number) =>
      q.recording_name === "A duet"
        ? { index, artist_credit_name: "Kanye West & JAY-Z", artist_mbids: ["duo", "jay"] }
        : { index, artist_credit_name: "Kanye West", artist_mbids: ["ye"] });
  });
  await api.identify([{ name: "Kanye West", tracks: ["A duet", "Stronger"] }]);
  await api.similar("Kanye West");
  assert.deepEqual(asked.at(-1)!.body[0].artist_mbids, ["ye"]);
});

test("the listener's own name for an artist is the one used", async (t) => {
  answers(t, () => [near("ye", "Ye", 10)]);
  seed([seedOf("Kanye West", "ye"), seedOf("Nas", "nas")]);
  assert.deepEqual(await api.similar("Nas"), [{ name: "Kanye West", match: 1, id: "ye" }]);
});

test("artists nobody recognises have no ties, and cost no more requests", async (t) => {
  const asked = answers(t, () => []);
  assert.deepEqual(await api.identify([{ name: "My Neighbour", tracks: ["Demo"] }]), new Set());
  assert.deepEqual(await api.similar("My Neighbour"), []);
  assert.deepEqual(await api.tags("My Neighbour"), []);
  assert.equal(asked.length, 1);
});

test("artists that couldn't be asked about are counted, not forgotten", async (t) => {
  answers(t, () => new TypeError("network"));
  assert.deepEqual(await api.identify([
    { name: "Justice", tracks: ["Genesis"] },
    { name: "Air", tracks: ["Kelly"] },
  ]), new Set(["Justice", "Air"]));
});

test("a connection that stays down fails, rather than reading as nobody", async (t) => {
  seed([seedOf("Justice", "j")]);
  const asked = answers(t, () => new TypeError("network"));
  await assert.rejects(api.similar("Justice"));
  assert.equal(asked.length, 5);
  await assert.rejects(api.tags("Justice"));
  await assert.rejects(api.listeners("Justice"));
});

test("when everything fails, the rest gives up without waiting", async (t) => {
  const names = Array.from({ length: 100 }, (_, i) => `Artist ${i}`);
  seed(names.map((name) => seedOf(name, name)));
  const asked = answers(t, (_, n) => (n <= 200 ? new TypeError("network") : []));
  const results = await Promise.allSettled(names.map((n) => api.similar(n)));
  assert.ok(results.every((r) => r.status === "rejected"));
  assert.ok(asked.length < 200, `${asked.length} requests for 100 artists`);
  // One that works is enough to believe in it again.
  t.mock.restoreAll();
  answers(t, () => []);
  await api.similar("Artist 1");
});

test("being told to slow down is waited out", async (t) => {
  seed([seedOf("Justice", "j")]);
  const asked = answers(t, (_, n) => (n < 3 ? 429 : [near("a", "Air", 1)]));
  assert.equal((await api.similar("Justice")).length, 1);
  assert.equal(asked.length, 3);
});

test("a refusal is not asked again", async (t) => {
  seed([seedOf("Justice", "j")]);
  const asked = answers(t, () => 401);
  await assert.rejects(api.similar("Justice"), { status: 401 });
  assert.equal(asked.length, 1);
});

test("many artists' styles are one request, and jokes aren't styles", async (t) => {
  seed([seedOf("Justice", "j"), seedOf("Air", "a"), seedOf("Nobody", "n")]);
  const tag = (tag: string, count: number, genre = true) => ({
    tag, count, ...(genre ? { genre_mbid: "g" } : {}),
  });
  const asked = answers(t, () => [
    { artist_mbid: "j", tag: { artist: [tag("House", 2), tag("Electro", 9), tag("french", 20, false), tag("seen live", 30, false)] } },
    { artist_mbid: "a", tag: { artist: [tag("downtempo", 1)] } },
  ]);
  assert.deepEqual(await Promise.all(["Justice", "Air", "Nobody"].map((n) => api.tags(n))), [
    ["electro", "house", "french"], ["downtempo"], [],
  ]);
  assert.equal(asked.length, 1);
});

test("the cover is the artist's own latest album when it can be", () => {
  const record = (date: string, type: string, artists: number, caa_id: number | null) => ({
    date, type, caa_id, caa_release_mbid: `r${caa_id}`, artists: Array(artists).fill({}),
  });
  const cover = api.albumCover([
    record("2024", "Album", 2, 1),
    record("2010", "Album", 1, 2),
    record("2020", "Album", 1, 3),
    record("2025", "Single", 1, 4),
    record("2026", "Album", 1, null),
  ]);
  assert.match(cover, /\/r3\/3-250\.jpg$/);
  assert.equal(api.albumCover([]), "");
});

test("a search puts the namesake people listen to first", async (t) => {
  answers(t, ({ url, body }) =>
    url.includes("musicbrainz")
      ? { artists: [{ id: "1", name: "Justice" }, { id: "2", name: "Justice" }, { id: "3", name: "Just Jack" }] }
      : body.artist_mbids.map((artist_mbid: string) => ({
          artist_mbid,
          total_user_count: { 1: 3, 2: 9000, 3: 500 }[artist_mbid],
        })),
  );
  assert.deepEqual(await api.searchArtists("just"), [{ name: "Justice", id: "2" }, { name: "Just Jack", id: "3" }]);
});

test("an artist reached by name is the one of that name, however unknown", async (t) => {
  // Thirty better known artists with "Man" in their name.
  const others = Array.from({ length: 30 }, (_, i) => ({ id: `o${i}`, name: `Man ${i}` }));
  const asked = answers(t, ({ url, body }) => {
    if (url.includes("musicbrainz")) return { artists: [...others, { id: "man", name: "Man" }] };
    if (url.includes("popularity")) {
      return body.artist_mbids.map((id: string) => ({
        artist_mbid: id, total_user_count: id === "man" ? 30 : 5000,
      }));
    }
    return [near("x", "Else", 1)];
  });
  assert.equal((await api.similar("Man", { urgent: true })).length, 1);
  assert.deepEqual(asked.at(-1)!.body[0].artist_mbids, ["man"]);
});

test("a name isn't settled while nobody can say who is best known", async (t) => {
  answers(t, ({ url }) =>
    url.includes("musicbrainz") ? { artists: [{ id: "1", name: "Nirvana" }] } : 401,
  );
  await assert.rejects(api.similar("Nirvana", { urgent: true }));
});

test("a namesake of one of the listener's artists isn't taken for them", async (t) => {
  answers(t, () => [near("other", "Air", 10), near("b", "Else", 5)]);
  seed([seedOf("Justice", "j"), seedOf("Air", "a")]);
  assert.deepEqual((await api.similar("Justice")).map((n) => n.name), ["Else"]);
});

test("each library keeps its own names", async (t) => {
  answers(t, () => [near("ye", "Ye", 10)]);
  const one = api.namesFor([seedOf("Nas", "nas"), seedOf("Kanye West", "ye")]);
  api.use(one);
  api.use(api.namesFor([seedOf("Nas", "nas")]));
  assert.equal((await api.similar("Nas"))[0].name, "Ye");
  api.use(one);
  assert.equal((await api.similar("Nas"))[0].name, "Kanye West");
});

test("one song that leads to a cover band is outvoted", async (t) => {
  const asked = answers(t, ({ url, body }) =>
    !url.includes("acr-lookup") ? [] : body.map((q: any, index: number) => ({
      index,
      artist_credit_name: "Lady Gaga",
      artist_mbids: [q.recording_name === "Die With A Smile" ? "covers" : "gaga"],
    })));
  await api.identify([
    { name: "Lady Gaga", tracks: ["Die With A Smile", "Bad Romance", "Poker Face"] },
  ]);
  await api.similar("Lady Gaga");
  assert.deepEqual(asked.at(-1)!.body[0].artist_mbids, ["gaga"]);
});

test("a title is also asked about without what Spotify adds to it", () => {
  assert.equal(api.plainTitle("No Promises (feat. Demi Lovato)"), "No Promises");
  assert.equal(api.plainTitle("DADDY ft. CL of 2NE1"), "DADDY");
  assert.equal(api.plainTitle("La Jeepeta - Remix"), "La Jeepeta");
  assert.equal(api.plainTitle("Stay With Me"), "Stay With Me");
  assert.equal(api.plainTitle("(I Can't Get No) Satisfaction"), "(I Can't Get No) Satisfaction");
});

test("an artist nobody recognised is met among another one's neighbours", async (t) => {
  const asked = answers(t, ({ url }) =>
    url.includes("acr-lookup") ? [] : [near("diaz", "Álvaro Díaz", 9)]);
  seed([seedOf("Mora", "mora")]);
  await api.identify([{ name: "Alvaro Diaz", tracks: ["Problemón"] }]);
  assert.equal(api.met("Alvaro Diaz"), false);
  assert.deepEqual(await api.similar("Mora"), [{ name: "Álvaro Díaz", match: 1, id: "diaz" }]);
  assert.equal(api.met("Alvaro Diaz"), true);
  await api.similar("Alvaro Diaz");
  assert.deepEqual(asked.at(-1)!.body[0].artist_mbids, ["diaz"]);
});
