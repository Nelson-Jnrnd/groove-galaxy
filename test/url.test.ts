/**
 * What a URL means — for rolling periods and for historical frames alike.
 *
 * These are the two parsers a shared link depends on, so they are pinned
 * here rather than trusted to the browser (§52).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PERIOD,
  describePeriod,
  parsePeriod,
  periodInfo,
  PERIODS,
  playFloor,
} from "../src/lib/period.ts";
import { parseView, samePlace, sameView, toSearch } from "../src/lib/viewstate.ts";

/* ─── rolling periods ────────────────────────────────────────────────── */

test("every period is offered, under a name meant for people", () => {
  assert.deepEqual(
    PERIODS.map((p) => p.value),
    ["7day", "1month", "3month", "6month", "12month", "overall"],
  );
  // TP-REQ-2 — nothing a visitor reads is an API token.
  for (const p of PERIODS) {
    assert.doesNotMatch(p.short, /day|month|overall/);
    assert.doesNotMatch(p.label, /^\d+(day|month)$/);
  }
});

test("thresholds adapt to the window and never exceed the all-time one", () => {
  const floors = PERIODS.map((p) => p.minPlays);
  assert.deepEqual(floors, [2, 3, 5, 8, 10, 25]);
  // Shorter windows always ask for less (TP-REQ-13).
  for (let i = 1; i < floors.length; i++) assert.ok(floors[i] > floors[i - 1]);
});

test("a missing, unknown or malformed period is all time", () => {
  assert.equal(parsePeriod(null), "overall");
  assert.equal(parsePeriod(""), "overall");
  assert.equal(parsePeriod("last-tuesday"), "overall");
  assert.equal(parsePeriod("9month"), "overall");
  assert.equal(parsePeriod("<script>"), "overall");
  assert.equal(DEFAULT_PERIOD, "overall");
});

test("valid periods survive the round trip, whatever their casing", () => {
  for (const p of PERIODS) {
    assert.equal(parsePeriod(p.value), p.value);
    assert.equal(parsePeriod(p.value.toUpperCase()), p.value);
    assert.equal(parsePeriod(` ${p.value} `), p.value);
  }
});

test("a windowed caption never implies lifetime plays (TP-REQ-21)", () => {
  const facts = { shown: 74, total: 4200, floor: 5, until: "12 March 2026" };
  const windowed = describePeriod("3month", facts);
  assert.match(windowed, /last 3 months of the history, up to 12 March 2026/);
  assert.match(windowed, /not lifetime plays/);
  assert.match(describePeriod("overall", facts), /out of 4,200 in the whole history/);
  assert.equal(periodInfo("3month").suffix, "last 3 months");
});

test("the floor comes down for a light listener, but never to one play", () => {
  const heavy = Array.from({ length: 200 }, (_, i) => 400 - i);
  assert.equal(playFloor("overall", heavy), 25);
  const light = Array.from({ length: 110 }, (_, i) => 110 - i);
  assert.equal(playFloor("overall", light), 11); // which leaves a hundred of them
  assert.equal(playFloor("overall", [9, 4, 1]), 2);
  assert.equal(playFloor("7day", heavy), 2);
});

/* ─── view state ─────────────────────────────────────────────────────── */

test("a bare URL is the visitor's own all-time map", () => {
  const state = parseView("", true);
  assert.deepEqual(state, {
    library: "mine",
    period: "overall",
    mode: "map",
    frame: null,
    explore: null,
  });
  assert.equal(toSearch(state), "");
});

test("a period URL reopens the same library and window (TP-REQ-11)", () => {
  const state = parseView("?library=example&period=3month", true);
  assert.equal(state.library, "example");
  assert.equal(state.period, "3month");
  assert.equal(state.mode, "map");
  assert.equal(toSearch(state), "?library=example&period=3month");
  assert.deepEqual(parseView(toSearch(state), true), state);
});

test("without a history of their own, a visitor sees the example", () => {
  assert.equal(parseView("", false).library, "example");
  assert.equal(parseView("?library=mine&period=3month", false).library, "example");
  assert.equal(parseView("?library=example", true).library, "example");
  // An address from when this was about Last.fm accounts.
  assert.equal(parseView("?user=someone", true).library, "mine");
});

test("an unknown period in a URL falls back rather than failing", () => {
  const state = parseView("?library=example&period=forever", true);
  assert.equal(state.period, "overall");
  assert.equal(state.mode, "map");
});

test("a timeline URL reproduces library, mode and frame (TE-REQ-26)", () => {
  const state = parseView("?library=example&view=timeline&year=2024", true);
  assert.equal(state.mode, "timeline");
  assert.equal(state.frame, "2024");
  assert.equal(toSearch(state), "?library=example&view=timeline&year=2024");
  // TE-REQ-27 — nothing about playback is in the URL, so a shared 2024 link
  // opens on 2024 and stays there.
  assert.doesNotMatch(toSearch(state), /play/);
});

test("a month is a frame too", () => {
  const state = parseView("?library=example&view=timeline&month=2024-08", true);
  assert.equal(state.frame, "2024-08");
  assert.equal(toSearch(state), "?library=example&view=timeline&month=2024-08");
});

test("a malformed frame is dropped, not obeyed", () => {
  assert.equal(parseView("?view=timeline&year=99", true).frame, null);
  assert.equal(parseView("?view=timeline&year=abcd", true).frame, null);
  assert.equal(parseView("?view=timeline&month=2024-13", true).frame, null);
  assert.equal(parseView("?view=timeline", true).mode, "timeline");
});

test("the timeline carries the rolling period so leaving can restore it (§41)", () => {
  const map = parseView("?library=example&period=12month", true);
  const timeline = { ...map, mode: "timeline" as const, frame: "2024" };
  const url = toSearch(timeline);
  assert.match(url, /period=12month/);
  const reopened = parseView(url, true);
  assert.equal(reopened.mode, "timeline");
  assert.equal(reopened.period, "12month");
  assert.deepEqual(
    { ...reopened, mode: "map", frame: null },
    map,
    "exiting returns to the 12-month map, not to all time",
  );
});

test("sameView knows what counts as the same map", () => {
  const a = parseView("?library=example&period=3month", true);
  assert.ok(sameView(a, parseView("?library=example&period=3month", true)));
  assert.ok(!sameView(a, parseView("?library=example&period=6month", true)));
  assert.ok(!sameView(a, parseView("?period=3month", true)));
  assert.ok(!sameView(a, parseView("?library=example&view=timeline", true)));

  const y2024 = parseView("?library=example&view=timeline&year=2024", true);
  const y2025 = parseView("?library=example&view=timeline&year=2025", true);
  assert.ok(!sameView(y2024, y2025));
  // In timeline mode the rolling period is baggage, not identity.
  assert.ok(
    sameView(y2024, parseView("?library=example&view=timeline&year=2024&period=6month", true)),
  );
});

/* ─── exploration (EXP §17, §24) ─────────────────────────────────────── */

test("an exploration URL reopens the library, the period and the artist", () => {
  const state = parseView("?library=example&period=3month&explore=Justice", true);
  assert.equal(state.mode, "map");
  assert.equal(state.explore, "Justice");
  assert.equal(toSearch(state), "?library=example&period=3month&explore=Justice");
  assert.deepEqual(parseView(toSearch(state), true), state);
});

test("an artist name is the anchor, so it survives a rebuilt map (§17)", () => {
  // Names round-trip through the URL whatever is in them; cluster ids are
  // deliberately never in there at all.
  const state = parseView("?library=example&explore=L%27Imp%C3%A9ratrice", true);
  assert.equal(state.explore, "L'Impératrice");
  assert.doesNotMatch(toSearch(state), /cluster/);
  assert.deepEqual(parseView(toSearch(state), true), state);
});

test("a malformed exploration parameter degrades to the plain Galaxy (§24)", () => {
  assert.equal(parseView("?explore=", true).explore, null);
  assert.equal(parseView("?explore=%20%20", true).explore, null);
  assert.equal(parseView(`?explore=${"x".repeat(400)}`, true).explore, null);
  assert.equal(parseView("?explore=bad%00name", true).explore, null);
  // …and the rest of the view still opens normally.
  const state = parseView("?library=example&period=6month&explore=", true);
  assert.equal(state.library, "example");
  assert.equal(state.period, "6month");
  assert.equal(state.mode, "map");
});

test("exploration is dropped in timeline mode, which is out of scope (§19)", () => {
  const state = parseView("?view=timeline&year=2024&explore=Justice", true);
  assert.equal(state.mode, "timeline");
  assert.equal(state.explore, null);
  assert.doesNotMatch(toSearch(state), /explore/);
});

test("travelling between systems is not a different map (EXP-REQ-19)", () => {
  // sameView is what stops the Galaxy being torn down and rebuilt on every
  // hop — the exploration is a layer over it, not a replacement for it.
  const galaxy = parseView("?library=example&period=3month", true);
  const exploring = parseView("?library=example&period=3month&explore=Justice", true);
  const further = parseView("?library=example&period=3month&explore=Breakbot", true);
  assert.ok(sameView(galaxy, exploring));
  assert.ok(sameView(exploring, further));
  assert.ok(!sameView(exploring, parseView("?library=example&period=6month&explore=Justice", true)));
});

/* ─── exploring from a genre or an artist ────────────────────────────── */

test("exploring from nowhere has an address, and so has every place in it", () => {
  const id = "8f6bd1e4-fbe1-4f50-aa9b-94c450ec0f11";
  for (const [search, place] of [
    ["?view=explore", null],
    ["?view=explore&genre=trip+hop", { kind: "genre", name: "trip hop" }],
    ["?view=explore&artist=Portishead", { kind: "artist", name: "Portishead" }],
    [`?view=explore&artist=Portishead&id=${id}`, { kind: "artist", name: "Portishead", id }],
  ] as const) {
    const view = parseView(search, true);
    assert.equal(view.mode, "discover");
    assert.deepEqual(view.place, place);
    assert.equal(toSearch(view), search);
  }
});

test("a malformed place is the start, and a malformed id is no id", () => {
  assert.equal(parseView("?view=explore&genre=%00", false).place, null);
  assert.equal(parseView(`?view=explore&artist=${"x".repeat(121)}`, false).place, null);
  assert.deepEqual(parseView("?view=explore&artist=Air&id=<b>", false).place, {
    kind: "artist",
    name: "Air",
  });
});

test("two places are one view, and a map is another", () => {
  const start = parseView("?view=explore", false);
  assert.ok(sameView(start, parseView("?view=explore&genre=jazz", false)));
  assert.ok(!sameView(start, parseView("", false)));
  assert.ok(!sameView(parseView("?view=timeline", false), start));
});

test("a genre and a band of the same name are two places", () => {
  assert.ok(!samePlace({ kind: "genre", name: "techno" }, { kind: "artist", name: "Techno" }));
  assert.ok(samePlace({ kind: "artist", name: "Bjork" }, { kind: "artist", name: "Björk", id: "x" }));
});
