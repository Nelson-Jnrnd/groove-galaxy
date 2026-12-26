/**
 * Just enough of the ZIP format to read a downloaded archive in the browser:
 * the list of files at its end, and one file at a time. Nothing is read into
 * memory before it is asked for.
 */

export interface ZipEntry {
  name: string;
  /** The unpacked contents, as text. */
  text: () => Promise<string>;
}

export class ZipError extends Error {}

const END_SIGNATURE = 0x06054b50;
const ENTRY_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_SIZE = 22;
const MAX_COMMENT = 0xffff;
/** What a 32-bit field says when the real number is in a ZIP64 record. */
const ZIP64 = 0xffffffff;

const viewOf = async (blob: Blob) => new DataView(await blob.arrayBuffer());

export async function isZip(file: Blob): Promise<boolean> {
  if (file.size < END_SIZE) return false;
  return (await viewOf(file.slice(0, 4))).getUint32(0, true) === LOCAL_SIGNATURE;
}

export async function readZip(file: Blob): Promise<ZipEntry[]> {
  // The directory is found from the end, past a comment of unknown length.
  const tailStart = Math.max(0, file.size - END_SIZE - MAX_COMMENT);
  const tail = await viewOf(file.slice(tailStart));
  let end = tail.byteLength - END_SIZE;
  while (end >= 0 && tail.getUint32(end, true) !== END_SIGNATURE) end--;
  if (end < 0) throw new ZipError("The archive is cut short.");

  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const offset = tail.getUint32(end + 16, true);
  if (size === ZIP64 || offset === ZIP64) {
    throw new ZipError("The archive is too large to read here.");
  }

  const directory = await viewOf(file.slice(offset, offset + size));
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (
      at + 46 > directory.byteLength ||
      directory.getUint32(at, true) !== ENTRY_SIGNATURE
    ) {
      throw new ZipError("The archive is damaged.");
    }
    const flags = directory.getUint16(at + 8, true);
    const method = directory.getUint16(at + 10, true);
    const packed = directory.getUint32(at + 20, true);
    const nameLength = directory.getUint16(at + 28, true);
    const extraLength = directory.getUint16(at + 30, true);
    const commentLength = directory.getUint16(at + 32, true);
    const start = directory.getUint32(at + 42, true);
    const name = new TextDecoder().decode(
      new Uint8Array(directory.buffer, at + 46, nameLength),
    );
    entries.push({
      name,
      text: () => unpack(file, { flags, method, packed, start }),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function unpack(
  file: Blob,
  entry: { flags: number; method: number; packed: number; start: number },
): Promise<string> {
  if (entry.flags & 1) throw new ZipError("The archive has a password.");
  if (entry.packed === ZIP64 || entry.start === ZIP64) {
    throw new ZipError("The archive is too large to read here.");
  }
  // The local header repeats the name with lengths of its own.
  const header = await viewOf(file.slice(entry.start, entry.start + 30));
  if (header.byteLength < 30 || header.getUint32(0, true) !== LOCAL_SIGNATURE) {
    throw new ZipError("The archive is damaged.");
  }
  const from =
    entry.start + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const body = file.slice(from, from + entry.packed);
  if (entry.method === 0) return body.text();
  if (entry.method !== 8) {
    throw new ZipError("The archive is packed in a way this page can't read.");
  }
  if (typeof DecompressionStream === "undefined") {
    throw new ZipError(
      "This browser can't open archives. Unzip it first, then choose the .json files.",
    );
  }
  try {
    return await new Response(
      body.stream().pipeThrough(new DecompressionStream("deflate-raw")),
    ).text();
  } catch {
    throw new ZipError("The archive is damaged.");
  }
}
