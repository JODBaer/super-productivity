/**
 * Minimal ZIP reader for the Google Takeout archive. Reads only the central
 * directory and the entries asked for, so a large export with images is never
 * loaded whole. Supports stored and deflated entries and ZIP64 (Takeout uses it
 * for big archives). No dependency: inflating uses the platform's
 * DecompressionStream, injectable for tests.
 */

export interface ZipSource {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

export type InflateRaw = (bytes: Uint8Array) => Promise<Uint8Array>;

export interface ZipEntry {
  name: string;
  readText(): Promise<string>;
}

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;
const EOCD_MIN = 22;
/** EOCD record + the longest possible archive comment */
const EOCD_SEARCH = EOCD_MIN + MAX_U16;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

export class ZipFormatError extends Error {}

const view = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const u64 = (dv: DataView, offset: number): number =>
  Number(dv.getBigUint64(offset, true));

const utf8 = new TextDecoder('utf-8');

export const inflateRawWithStreams: InflateRaw = async (bytes) => {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

export const fileToZipSource = (file: Blob): ZipSource => ({
  size: file.size,
  read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
});

/** Returns null when the data is not a ZIP archive at all. */
export const listZipEntries = async (
  source: ZipSource,
  inflateRaw: InflateRaw = inflateRawWithStreams,
): Promise<ZipEntry[] | null> => {
  if (source.size < EOCD_MIN) {
    return null;
  }
  const tailStart = Math.max(0, source.size - EOCD_SEARCH);
  const tail = await source.read(tailStart, source.size);
  const tailView = view(tail);
  let eocd = -1;
  for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
    if (tailView.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) {
    return null;
  }

  let count = tailView.getUint16(eocd + 10, true);
  let cdSize = tailView.getUint32(eocd + 12, true);
  let cdOffset = tailView.getUint32(eocd + 16, true);
  if (count === MAX_U16 || cdSize === MAX_U32 || cdOffset === MAX_U32) {
    const locator = eocd - 20;
    if (locator < 0 || tailView.getUint32(locator, true) !== SIG_ZIP64_LOCATOR) {
      throw new ZipFormatError('ZIP64 locator missing');
    }
    const z64Offset = u64(tailView, locator + 8);
    const z64 = view(await source.read(z64Offset, z64Offset + 56));
    if (z64.getUint32(0, true) !== SIG_ZIP64_EOCD) {
      throw new ZipFormatError('ZIP64 end record missing');
    }
    count = u64(z64, 32);
    cdSize = u64(z64, 40);
    cdOffset = u64(z64, 48);
  }

  const cd = await source.read(cdOffset, cdOffset + cdSize);
  const cdView = view(cd);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || cdView.getUint32(p, true) !== SIG_CENTRAL) {
      throw new ZipFormatError('Broken central directory');
    }
    const method = cdView.getUint16(p + 10, true);
    let compressedSize = cdView.getUint32(p + 20, true);
    let uncompressedSize = cdView.getUint32(p + 24, true);
    const nameLength = cdView.getUint16(p + 28, true);
    const extraLength = cdView.getUint16(p + 30, true);
    const commentLength = cdView.getUint16(p + 32, true);
    let localOffset = cdView.getUint32(p + 42, true);
    const name = utf8.decode(cd.subarray(p + 46, p + 46 + nameLength));

    // ZIP64 extra field: the 64-bit values, in this order, for each 32-bit
    // field that is saturated
    let e = p + 46 + nameLength;
    const extraEnd = e + extraLength;
    while (e + 4 <= extraEnd) {
      const id = cdView.getUint16(e, true);
      const size = cdView.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (uncompressedSize === MAX_U32) {
          uncompressedSize = u64(cdView, q);
          q += 8;
        }
        if (compressedSize === MAX_U32) {
          compressedSize = u64(cdView, q);
          q += 8;
        }
        if (localOffset === MAX_U32) {
          localOffset = u64(cdView, q);
        }
      }
      e += 4 + size;
    }
    p = extraEnd + commentLength;

    if (name.endsWith('/')) {
      continue;
    }
    const entryCompressedSize = compressedSize;
    const entryOffset = localOffset;
    entries.push({
      name,
      readText: async () => {
        const local = view(await source.read(entryOffset, entryOffset + 30));
        if (local.getUint32(0, true) !== SIG_LOCAL) {
          throw new ZipFormatError(`Broken entry: ${name}`);
        }
        const dataStart =
          entryOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
        const data = await source.read(dataStart, dataStart + entryCompressedSize);
        if (method === METHOD_STORED) {
          return utf8.decode(data);
        }
        if (method === METHOD_DEFLATE) {
          return utf8.decode(await inflateRaw(data));
        }
        throw new ZipFormatError(`Unsupported compression in ${name}`);
      },
    });
  }
  return entries;
};
