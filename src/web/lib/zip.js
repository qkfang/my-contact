// Writes ZIP files without a dependency. Each entry is held in memory while it is written, which suits
// files of up to a few tens of MB, such as the 25 MB that a person's file can be.
import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';

const deflate = promisify(deflateRaw);
// Larger archives need the ZIP64 format, which this does not write.
const MAX_SIZE = 0xffffffff;
const MAX_ENTRIES = 0xffff;
const UTF8_NAMES = 0x0800;

const u16 = (value) => {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
};
const u32 = (value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
};

/**
 * The bytes of a ZIP file, a piece at a time. `entries` gives { name, data, compress }, where data is a
 * Buffer. Compressing suits text, as photos and most files are compressed already.
 */
export async function* zip(entries, modified = new Date()) {
  // To the nearest 2 seconds, as ZIP files keep it.
  const time = (modified.getHours() << 11) | (modified.getMinutes() << 5) | (modified.getSeconds() >> 1);
  const date = ((modified.getFullYear() - 1980) << 9) | ((modified.getMonth() + 1) << 5) | modified.getDate();
  // What the entry's own header and its header in the directory at the end share.
  const shared = (e) => [
    u16(20), u16(UTF8_NAMES), u16(e.method), u16(time), u16(date),
    u32(e.crc), u32(e.packed), u32(e.size), u16(e.name.length), u16(0),
  ];

  const written = [];
  let offset = 0;
  for await (const { name, data, compress = false } of entries) {
    const body = compress ? await deflate(data) : data;
    const entry = {
      name: Buffer.from(name), method: compress ? 8 : 0, crc: crc32(data), packed: body.length, size: data.length, offset,
    };
    offset += 30 + entry.name.length + body.length;
    if (offset > MAX_SIZE || written.length === MAX_ENTRIES) {
      throw Object.assign(new Error('The backup is too large for a ZIP file.'), { status: 413, expose: true });
    }
    written.push(entry);
    yield Buffer.concat([u32(0x04034b50), ...shared(entry), entry.name]);
    yield body;
  }

  const directory = Buffer.concat(written.flatMap((e) => [
    u32(0x02014b50), u16(20), ...shared(e), u16(0), u16(0), u16(0), u32(0), u32(e.offset), e.name,
  ]));
  yield directory;
  yield Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(written.length), u16(written.length), u32(directory.length), u32(offset), u16(0),
  ]);
}
