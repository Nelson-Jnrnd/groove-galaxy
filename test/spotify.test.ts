/** Reading what Spotify sends, in every shape it comes in. */
import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { importFiles, isHistoryFile, readRow } from "../src/lib/spotify.ts";
import { topArtists, type Library } from "../src/lib/library.ts";

const extended = (ts: string, artist: string | null, track: string | null, ms = 200_000) => ({
  ts,
  platform: "android",
  ms_played: ms,
  master_metadata_track_name: track,
  master_metadata_album_artist_name: artist,
  master_metadata_album_album_name: track && "An album",
  episode_name: track ? null : "A podcast",
});
const recent = (endTime: string, artistName: string, trackName: string, msPlayed = 200_000) => ({
  endTime, artistName, trackName, msPlayed,
});

const json = (name: string, rows: unknown) => new File([JSON.stringify(rows)], name);

/** A real archive, built by hand so that nothing but the format is trusted. */
function zip(files: [name: string, body: string][], { store = false, comment = "" } = {}): File {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, body] of files) {
    const data = store ? Buffer.from(body) : deflateRawSync(body);
    const title = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt16LE(title.length, 26);
    local.writeUInt16LE(4, 28); // an extra field only the local header has
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(store ? 0 : 8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(Buffer.byteLength(body), 24);
    entry.writeUInt16LE(title.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, title, Buffer.alloc(4), data);
    directory.push(entry, title);
    offset += 34 + title.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return new File([Buffer.concat([...parts, ...directory, end, Buffer.from(comment)])], "my_spotify_data.zip");
}

const counts = (lib: Library) =>
  Object.fromEntries(topArtists(lib, "overall").artists.map((a) => [a.name, a.plays]));

test("songs heard for thirty seconds count, and nothing else does", () => {
  assert.ok(readRow(extended("2024-01-01T10:00:00Z", "Air", "Kelly", 30_000)));
  assert.equal(readRow(extended("2024-01-01T10:00:00Z", "Air", "Kelly", 29_999)), null);
  assert.equal(readRow(extended("2024-01-01T10:00:00Z", null, null)), null);
  assert.equal(readRow(extended("not a date", "Air", "Kelly")), null);
  assert.equal(readRow(extended("2024-01-01T10:00:00Z", "Various Artists", "Kelly")), null);
});

test("both formats give the same moment, read as UTC", () => {
  const a = readRow(extended("2024-07-01T17:05:00Z", "Air", "Kelly"))!;
  const b = readRow(recent("2024-07-01 17:05", "Air", "Kelly"))!;
  assert.equal(a.at, b.at);
});

test("the archive is read as it comes, whichever way it is packed", async () => {
  const files: [string, string][] = [
    ["Spotify Extended Streaming History/ReadMeFirst.pdf", "%PDF"],
    ["Spotify Extended Streaming History/Streaming_History_Audio_2023_0.json",
      JSON.stringify([extended("2023-01-01T10:00:00Z", "Björk", "Jóga")])],
    ["Spotify Extended Streaming History/Streaming_History_Audio_2024_1.json",
      JSON.stringify([extended("2024-01-01T10:00:00Z", "Björk", "Army of Me")])],
    ["Spotify Extended Streaming History/Streaming_History_Video_2024.json", "not even json"],
  ];
  assert.deepEqual(counts(await importFiles([zip(files)])), { Björk: 2 });
  assert.deepEqual(counts(await importFiles([zip(files, { store: true, comment: "hi" })])), { Björk: 2 });
});

test("only listening files are opened inside an archive", () => {
  assert.ok(isHistoryFile("MyData/StreamingHistory0.json"));
  assert.ok(isHistoryFile("Spotify Account Data/StreamingHistory_music_0.json"));
  assert.ok(isHistoryFile("MyData/endsong_3.json"));
  assert.ok(!isHistoryFile("Spotify Account Data/StreamingHistory_podcast_0.json"));
  assert.ok(!isHistoryFile("__MACOSX/MyData/._endsong_3.json"));
  assert.ok(!isHistoryFile("MyData/Payments.json"));
});

test("the same file given twice counts once", async () => {
  const rows = [
    extended("2024-01-01T10:00:00Z", "Air", "Kelly"),
    extended("2024-01-01T10:04:00Z", "Air", "Kelly"),
  ];
  const lib = await importFiles([json("a.json", rows), json("a (1).json", rows)]);
  assert.deepEqual(counts(lib), { Air: 2 });
});

test("where the two formats overlap, the extended one is believed", async () => {
  const lib = await importFiles([
    json("StreamingHistory_music_0.json", [
      recent("2024-01-01 10:00", "Air", "Kelly", 200_001),
      recent("2024-03-01 10:00", "Air", "Kelly"),
    ]),
    json("Streaming_History_Audio_0.json", [
      extended("2023-01-01T10:00:00Z", "Air", "Kelly"),
      extended("2024-01-01T10:00:30Z", "Air", "Kelly"),
    ]),
  ]);
  assert.deepEqual(counts(lib), { Air: 3 });
});

test("plays come out in order, whatever order the files are in", async () => {
  const lib = await importFiles([
    json("b.json", [extended("2024-01-01T10:00:00Z", "B", "b")]),
    json("a.json", [extended("2020-01-01T10:00:00Z", "A", "a")]),
  ]);
  assert.ok(lib.at[0] < lib.at[1]);
});

test("what can't be used is refused with a reason", async () => {
  const refuses = (files: File[], reason: RegExp) =>
    assert.rejects(importFiles(files), (err: Error) => {
      assert.match(err.message, reason);
      return true;
    });
  await refuses([new File(["hello"], "notes.txt")], /Choose the \.zip/);
  await refuses([zip([["MyData/Playlist1.json", "{}"]])], /no listening history/);
  await refuses([json("Playlist1.json", { playlists: [] })], /aren't a listening history/);
  await refuses([new File(["[{"], "endsong_0.json")], /endsong_0\.json is damaged/);
  await refuses([json("a.json", [extended("2024-01-01T10:00:00Z", null, null)])], /no music/);
  await refuses([new File(["not a zip"], "my_spotify_data.zip")], /archive is damaged/);
  const whole = zip([["endsong_0.json", "[]"]]);
  await refuses([new File([whole.slice(0, 60)], "cut.zip")], /cut short/);
});
