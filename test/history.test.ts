/** A listening history → calendar frames. */
import test from "node:test";
import assert from "node:assert/strict";
import {
  dayLabel,
  frameIdOf,
  frameLabel,
  frameShort,
  historyFrames,
  monthToOpen,
  nearestFrame,
  resolutionOf,
} from "../src/lib/history.ts";
import { libraryOf, seconds } from "./plays.ts";

test("a play belongs to the year and month of its own date", () => {
  assert.equal(frameIdOf(seconds("2024-12-31T23:59:59Z"), "year"), "2024");
  assert.equal(frameIdOf(seconds("2025-01-01T00:00:00Z"), "year"), "2025");
  assert.equal(frameIdOf(seconds("2024-08-01T00:00:00Z"), "month"), "2024-08");
});

test("plays are added up per artist, in the frame they fall in", () => {
  const frames = historyFrames(
    libraryOf([
      ["2025-01-01T00:00:00Z", "Justice"],
      ["2024-12-31T23:59:59Z", "Justice"],
      ["2024-02-01T10:00:00Z", "Parcels"],
      ["2024-03-01T10:00:00Z", "Justice", "D.A.N.C.E."],
    ]),
    "year",
  );
  assert.deepEqual([...frames.keys()], ["2024", "2025"]);
  assert.deepEqual([...frames.get("2024")!.artists], [["Justice", 2], ["Parcels", 1]]);
  assert.equal(frames.get("2024")!.totalPlays, 3);
  assert.equal(frames.get("2025")!.totalPlays, 1);
});

test("a quiet stretch in the middle is still there", () => {
  const lib = libraryOf([
    ["2022-11-30T10:00:00Z", "Justice"],
    ["2023-02-01T10:00:00Z", "Justice"],
  ]);
  assert.deepEqual([...historyFrames(lib, "month").keys()], [
    "2022-11", "2022-12", "2023-01", "2023-02",
  ]);
  assert.equal(historyFrames(lib, "month").get("2022-12")!.totalPlays, 0);
});

test("a history with nothing in it has no frames", () => {
  assert.equal(historyFrames(libraryOf([]), "year").size, 0);
});

test("frames are labelled the way the timeline shows them", () => {
  assert.equal(frameLabel("2024"), "2024");
  assert.equal(frameLabel("2024-08"), "August 2024");
  assert.equal(dayLabel(seconds("2026-03-12T23:00:00Z")), "12 March 2026");
});

/* ─── opening a frame that may not exist ─────────────────────────────── */

test("a frame that exists is the one that opens", () => {
  assert.equal(nearestFrame(["2019", "2020", "2021"], "2020"), "2020");
});

test("a year outside the listening opens the closest one", () => {
  assert.equal(nearestFrame(["2019", "2020", "2021"], "2005"), "2019");
  assert.equal(nearestFrame(["2019", "2020", "2021"], "2040"), "2021");
  assert.equal(nearestFrame([], "2020"), null);
});

test("switching to months lands inside the year, or as near as it gets", () => {
  assert.equal(nearestFrame(["2020-11", "2020-12", "2021-01"], "2020-12"), "2020-12");
  assert.equal(nearestFrame(["2026-01", "2026-02", "2026-03"], "2026-12"), "2026-03");
});

test("a frame id says which resolution it belongs to", () => {
  assert.equal(resolutionOf(null), "year");
  assert.equal(resolutionOf("2024"), "year");
  assert.equal(resolutionOf("2024-08"), "month");
  assert.equal(frameShort("2024-08"), "Aug 24");
  assert.equal(frameShort("2024"), "2024");
});

test("switching to months opens the last one with something in it", () => {
  const lib = libraryOf([
    ["2026-03-01T00:00:00Z", "A"], ["2026-03-02T00:00:00Z", "B"],
    ["2026-05-01T00:00:00Z", "A"],
  ]);
  assert.equal(monthToOpen(lib, "2026", 2), "2026-03");
  assert.equal(monthToOpen(lib, "2026", 9), "2026-05");
});
