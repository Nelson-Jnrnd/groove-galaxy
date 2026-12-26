/** Counting a history: which plays a period covers, and who comes out on top. */
import test from "node:test";
import assert from "node:assert/strict";
import { periodStart, playedTogether, topArtists } from "../src/lib/library.ts";
import { libraryOf, seconds } from "./plays.ts";

test("periods count back from the last play, not from today", () => {
  const lib = libraryOf([
    ["2020-01-01T00:00:00Z", "Old"],
    ["2020-05-10T12:00:00Z", "Recent"],
    ["2020-05-14T12:00:00Z", "Recent"],
  ]);
  const week = topArtists(lib, "7day");
  assert.deepEqual(week.artists.map((a) => [a.name, a.plays]), [["Recent", 2]]);
  assert.equal(topArtists(lib, "overall").total, 2);
});

test("a month back from the 31st is the end of the shorter month", () => {
  const lib = libraryOf([["2023-03-31T12:00:00Z", "A"]]);
  assert.equal(periodStart(lib, "1month"), seconds("2023-02-28T12:00:00Z"));
  assert.equal(periodStart(lib, "12month"), seconds("2022-03-31T12:00:00Z"));
});

test("artists come most played first, with the tracks to know them by", () => {
  const lib = libraryOf([
    ["2024-01-01T00:00:00Z", "Air", "La femme d'argent"],
    ["2024-01-02T00:00:00Z", "Justice", "Genesis"],
    ["2024-01-03T00:00:00Z", "Justice", "D.A.N.C.E."],
    ["2024-01-04T00:00:00Z", "Justice", "D.A.N.C.E."],
    ["2024-01-05T00:00:00Z", "Justice", "Stress"],
    ["2024-01-06T00:00:00Z", "Justice", "Phantom"],
    ["2024-01-07T00:00:00Z", "Justice", "Waters"],
    ["2024-01-08T00:00:00Z", "Justice", "Canon"],
  ]);
  const { artists } = topArtists(lib, "overall");
  assert.deepEqual(artists.map((a) => a.name), ["Justice", "Air"]);
  assert.equal(artists[0].plays, 7);
  assert.equal(artists[0].tracks.length, 5);
  assert.equal(artists[0].tracks[0], "D.A.N.C.E.");
});

test("two artists with a song of the same name stay apart", () => {
  const lib = libraryOf([
    ["2024-01-01T00:00:00Z", "A", "Home"],
    ["2024-01-02T00:00:00Z", "B", "Home"],
  ]);
  assert.equal(topArtists(lib, "overall").total, 2);
});

test("an artist who changed how they write their name is still one artist", () => {
  const lib = libraryOf([
    ["2020-01-01T00:00:00Z", "Charli XCX"],
    ["2024-01-02T00:00:00Z", "Charli xcx"],
  ]);
  assert.deepEqual(topArtists(lib, "overall").artists.map((a) => a.plays), [2]);
});

test("artists played in one sitting are next to each other, others aren't", () => {
  const plays: [string, string][] = [];
  for (let day = 1; day <= 4; day++) {
    const at = (time: string) => `2024-01-0${day}T${time}:00Z`;
    plays.push([at("10:00"), "Anri"], [at("10:04"), "Junko Yagami"], [at("20:00"), "Metallica"]);
  }
  const near = playedTogether(libraryOf(plays), ["Anri", "Junko Yagami", "Metallica"]);
  assert.deepEqual(near(0), [{ other: 1, score: 1 }]);
  assert.deepEqual(near(2), []);
});
