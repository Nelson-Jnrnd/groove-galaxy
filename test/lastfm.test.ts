/**
 * What the client does when Last.fm doesn't answer properly. There is no
 * IndexedDB here, so every read is a cache miss and reaches `fetch`.
 */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import * as api from "../src/lib/lastfm.ts";

type Reply = object | Error | number;

/** Answer requests from a list, one each, and count them. Waits are skipped. */
function replies(t: TestContext, list: Reply[]) {
  let calls = 0;
  t.mock.method(globalThis, "setTimeout", (fn: () => void, ms: number) => {
    // Back-off runs at once; the request timeout never fires.
    if (ms < 10000) queueMicrotask(fn);
    return 0;
  });
  t.mock.method(globalThis, "fetch", async () => {
    const reply = list[Math.min(calls++, list.length - 1)];
    if (reply instanceof Error) throw reply;
    if (typeof reply === "number") return new Response("oops", { status: reply });
    return new Response(JSON.stringify(reply));
  });
  return () => calls;
}

const tagsOf = (...names: string[]) => ({
  toptags: { tag: names.map((name) => ({ name, count: 100 })) },
});

test("a dropped connection is tried again", async (t) => {
  const calls = replies(t, [new TypeError("network"), tagsOf("house")]);
  assert.deepEqual(await api.tags("Justice"), ["house"]);
  assert.equal(calls(), 2);
});

test("a connection that stays down fails, rather than reading as no tags", async (t) => {
  const calls = replies(t, [new TypeError("network")]);
  await assert.rejects(api.tags("Justice"));
  await assert.rejects(api.artwork("Justice"));
  await assert.rejects(api.listeners("Justice"));
  assert.equal(calls(), 9);
});

test("a request that timed out is only tried once more", async (t) => {
  const calls = replies(t, [new DOMException("too slow", "AbortError")]);
  await assert.rejects(api.similar("Justice"));
  assert.equal(calls(), 2);
});

test("Last.fm being briefly unavailable is tried again", async (t) => {
  const calls = replies(t, [
    { error: 16, message: "temporarily unavailable" },
    503,
    tagsOf("house"),
  ]);
  assert.deepEqual(await api.tags("Justice"), ["house"]);
  assert.equal(calls(), 3);
});

test("an artist Last.fm has never heard of has no neighbours, tags or cover", async (t) => {
  replies(t, [{ error: 6, message: "The artist could not be found" }]);
  assert.deepEqual(await api.similar("zzz"), []);
  assert.deepEqual(await api.tags("zzz"), []);
  assert.equal(await api.artwork("zzz"), "");
});

test("an unknown account is still an error", async (t) => {
  replies(t, [{ error: 6, message: "User not found" }]);
  await assert.rejects(api.topArtists("zzz", "overall", 300), { code: 6 });
});

test("a key without Pro is refused at once, with its own code", async (t) => {
  const calls = replies(t, [{ error: 33, message: "Pro Required" }]);
  await assert.rejects(api.similar("Justice"), { code: api.PRO_REQUIRED });
  assert.equal(calls(), 1);
});

test("tags that don't describe music are left out", async (t) => {
  replies(t, [tagsOf("Seen Live", "indie", "favourites", "live electronic")]);
  assert.deepEqual(await api.tags("Justice"), ["indie", "live electronic"]);
});

test("a search returns names, and copes with a single match", async (t) => {
  replies(t, [{ results: { artistmatches: { artist: { name: "Justice" } } } }]);
  assert.deepEqual(await api.searchArtists("just"), ["Justice"]);
});
