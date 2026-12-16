/**
 * @jest-environment node
 */
import { deflateRawSync, inflateRawSync } from 'zlib';
import { listZipEntries, ZipSource } from './read-zip';

/** A minimal ZIP writer for the tests (CRC is not checked by the reader). */
const makeZip = (
  files: { name: string; text: string; deflate?: boolean }[],
): Uint8Array => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const raw = Buffer.from(file.text, 'utf8');
    const data = file.deflate ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(file.deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(file.deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
};

const source = (bytes: Uint8Array): ZipSource => ({
  size: bytes.length,
  read: async (start, end) => bytes.slice(start, end),
});

const inflate = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(inflateRawSync(bytes));

describe('listZipEntries', () => {
  it('lists files and reads stored and deflated entries', async () => {
    const zip = makeZip([
      { name: 'Takeout/Keep/Ä note.json', text: '{"title":"Ä"}', deflate: true },
      { name: 'Takeout/Keep/b.json', text: '{"title":"b"}' },
    ]);
    const entries = await listZipEntries(source(zip), inflate);
    expect(entries?.map((e) => e.name)).toEqual([
      'Takeout/Keep/Ä note.json',
      'Takeout/Keep/b.json',
    ]);
    expect(await entries![0].readText()).toBe('{"title":"Ä"}');
    expect(await entries![1].readText()).toBe('{"title":"b"}');
  });

  it('returns null for data that is not a ZIP', async () => {
    const bytes = new TextEncoder().encode('{"just":"json", "padding": "........."}');
    expect(await listZipEntries(source(bytes), inflate)).toBeNull();
  });
});
