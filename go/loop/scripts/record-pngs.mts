/**
 * Records what LobeHub's server makes of PNG files that are broken or unusual:
 * the hash of the smaller image, or none when sharp fails and the file is sent as
 * it is. libspng inside sharp reads far more than image/png does, and users have
 * such files. All of these are made up.
 *
 *   tsx loop/scripts/record-pngs.mts > pngs.jsonl
 *
 * It has to run on x86-64, like record-images.mts.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

if (process.arch !== 'x64') throw new Error('Record the images on x86-64: sharp rounds differently elsewhere.');
const root = path.resolve(import.meta.dirname, '../../..');
const sharp = createRequire(path.resolve(root, 'package.json'))('sharp');
const { sharpInlineImageNormalizer } = await import(
  pathToFileURL(path.resolve(root, 'apps/server/src/modules/ModelRuntime/inlineImageNormalizer.ts')).href
);

type Type = 0 | 2 | 3 | 4 | 6;
const bands = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const width = 31;
const height = 17;
const edge = 20;

const record = async (name: string, source: Buffer) => {
  let sha256: string | undefined;
  try {
    const out = await sharpInlineImageNormalizer({ base64: source.toString('base64'), mimeType: 'image/png' }, { maxBase64Bytes: 1e9, maxLongEdge: edge });
    sha256 = createHash('sha256').update(Buffer.from(out.base64, 'base64')).digest('hex');
  } catch {
    // The caller keeps the original.
  }
  process.stdout.write(`${JSON.stringify({ name, sha256, source: source.toString('base64') })}\n`);
};

const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);
const u32 = (n: number) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(n);
  return out;
};
const text = (s: string) => Buffer.from(s, 'latin1');
const none = Buffer.alloc(0);
const chunk = (type: string, data: Buffer = none, { crc, length }: { crc?: number; length?: number } = {}) => {
  const body = Buffer.concat([text(type), data]);
  return Buffer.concat([u32(length ?? data.length), body, u32(crc ?? zlib.crc32(body))]);
};
/** The same with a wrong checksum. */
const bad = (type: string, data: Buffer = none) => chunk(type, data, { crc: 0x12345678 });
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const file = (...parts: Buffer[]) => Buffer.concat([signature, ...parts]);
const header = (type: number, depth: number, interlace = 0, { w = width, h = height, method = 0, filter = 0 } = {}) =>
  Buffer.concat([u32(w), u32(h), Buffer.from([depth, type, method, filter, interlace])]);

/** All rows without a filter. */
const rowsOf = (type: Type, depth: number, interlace: number) => {
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  const rows: Buffer[] = [];
  for (const [left, top, right, down] of passes) {
    const across = Math.ceil((width - left) / right);
    for (let y = top; y < height; y += down) {
      const row = Buffer.alloc(1 + Math.ceil((across * bands[type] * depth) / 8));
      for (let x = 0; x < across; x++)
        for (let k = 0; k < bands[type]; k++) {
          const [column, i] = [left + x * right, x * bands[type] + k];
          const value = type === 3 ? (column + y) >> 3 : (column * 7 + y * (k + 1) * 5 + k * 40) & 255;
          if (depth === 16) row.writeUInt16BE((value << 8) | ((column * 7) & 255), 1 + 2 * i);
          else row[1 + ((i * depth) >> 3)] |= (type === 3 ? value : value >> (8 - depth)) << (8 - depth - ((i * depth) % 8));
        }
      rows.push(row);
    }
  }
  return Buffer.concat(rows);
};

const palette = Buffer.concat(Array.from({ length: 16 }, (_, i) => Buffer.from([i * 16, 255 - i * 16, (i * 40) & 255])));
const end = chunk('IEND');
const note = chunk('tEXt', text('a\0b'));
const junk = text('garbage garbage');
const phys = (x: number, y = x, unit = 1) => Buffer.concat([u32(x), u32(y), Buffer.from([unit])]);
const exif = (turn: number, before = '') => Buffer.concat([text(`${before}MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01`), u16(turn), Buffer.alloc(6)]);

const p3: Buffer = await sharp({ create: { background: '#c43', channels: 3, height: 9, width: 9 } }).withIccProfile('p3').png().toBuffer();
const iccAt = p3.indexOf('iCCP');
const icc = p3.subarray(iccAt + 4, iccAt + 4 + p3.readUInt32BE(iccAt - 4));
const profile = icc.subarray(icc.indexOf(0) + 2);
const named = (name: string, packed = profile, method = 0) => Buffer.concat([text(name), Buffer.from([0, method]), packed]);

/** Chunks that an image can do without. */
const extras: Record<string, Buffer[]> = {
  'a chunk of a program': [chunk('caBX', Buffer.alloc(900, 3))],
  'a chunk with a digit in its name': [chunk('ab1d', text('x'))],
  'a chunk with a small third letter': [chunk('abcd', text('x'))],
  'a critical chunk': [chunk('ABCD', text('x'))],
  'a length out of range': [chunk('tEXt', text('a\0b'), { length: 0x80000001 })],
  'a length that is too large': [chunk('tEXt', text('a\0b'), { length: 0x7fffffff })],
  'another header': [chunk('IHDR', header(2, 8))],
  'many texts': Array.from({ length: 25 }, () => note),
  'a broken text': [chunk('tEXt', text('nothing')), chunk('tEXt'), chunk('zTXt', text('a\0\0broken')), chunk('iTXt', text('a\0'))],
  'other broken chunks': [chunk('gAMA', Buffer.alloc(3)), chunk('sRGB', Buffer.from([9])), chunk('cHRM', Buffer.alloc(5)), chunk('sBIT', Buffer.alloc(9)), chunk('bKGD', Buffer.alloc(9)), chunk('hIST', Buffer.alloc(3)), chunk('tIME', Buffer.alloc(3)), chunk('sPLT', text('a')), chunk('acTL', Buffer.alloc(8)), chunk('oFFs', Buffer.alloc(2))],
  profile: [chunk('iCCP', icc)],
  'an empty profile, then a good one': [chunk('iCCP'), chunk('iCCP', icc)],
  'a broken profile, then a good one': [chunk('iCCP', text('icc\0\0broken')), chunk('iCCP', icc)],
  'a profile and more': [chunk('iCCP', Buffer.concat([icc, junk]))],
  'a profile that ends too early': [chunk('iCCP', icc.subarray(0, -60)), chunk('iCCP', icc)],
  'a profile without a checksum': [chunk('iCCP', icc.subarray(0, -4))],
  'a profile with a wrong checksum': [chunk('iCCP', Buffer.concat([icc.subarray(0, -1), Buffer.from([icc.at(-1)! ^ 1])]))],
  'a profile of another method': [chunk('iCCP', named('icc', profile, 1)), chunk('iCCP', icc)],
  'a profile without a name': [chunk('iCCP', named('')), chunk('iCCP', icc)],
  'a profile with spaces around its name': [chunk('iCCP', named(' a'))],
  'a profile with two spaces in its name': [chunk('iCCP', named('a  b'))],
  'a profile with a control character in its name': [chunk('iCCP', named('a\x01b'))],
  'a profile with an accent in its name': [chunk('iCCP', named('caf\xE9'))],
  'a profile with 79 letters': [chunk('iCCP', named('n'.repeat(79)))],
  'a profile with 80 letters': [chunk('iCCP', named('n'.repeat(80)))],
  'a profile after sRGB': [chunk('sRGB', Buffer.from([0])), chunk('iCCP', icc)],
  'two densities': [chunk('pHYs', phys(5000)), chunk('pHYs', phys(7000))],
  'a density of ten bytes, then a good one': [chunk('pHYs', Buffer.concat([phys(5000), Buffer.alloc(1)])), chunk('pHYs', phys(7000))],
  'a density out of range, then a good one': [chunk('pHYs', phys(4e9)), chunk('pHYs', phys(7000))],
  'a density of an unknown unit, then a good one': [chunk('pHYs', phys(5000, 5000, 5)), chunk('pHYs', phys(7000))],
  EXIF: [chunk('eXIf', exif(6))],
  'two EXIF': [chunk('eXIf', exif(6)), chunk('eXIf', exif(3))],
  'broken EXIF, then a good one': [chunk('eXIf', junk), chunk('eXIf', exif(3))],
  'empty EXIF, then a good one': [chunk('eXIf'), chunk('eXIf', exif(3))],
  'EXIF with the prefix of a JPEG': [chunk('eXIf', exif(6, 'Exif\0\0'))],
};
for (const [type, data, other] of [['tEXt', text('a\0b'), text('a\0b')], ['prVt', junk, junk], ['gAMA', u32(45_455), u32(45_455)], ['iCCP', icc, icc], ['pHYs', phys(5000), phys(7000)], ['eXIf', exif(6), exif(3)]] as const) {
  extras[`${type} with a wrong checksum`] = [bad(type, data)];
  extras[`${type} with a wrong checksum, then a good one`] = [bad(type, data), chunk(type, other)];
}

for (const [type, depth, interlace] of [[2, 8, 0], [3, 8, 0], [0, 1, 0], [6, 16, 0], [6, 8, 1]] as const) {
  const kind = `${type} ${depth}${interlace ? ' interlaced' : ''}`;
  const write = (name: string, ...parts: Buffer[]) => record(`${kind}: ${name}`, file(...parts));
  const rows = rowsOf(type, depth, interlace);
  const packed = zlib.deflateSync(rows);
  const open = zlib.deflateSync(rows, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  const stride = 1 + Math.ceil((width * bands[type] * depth) / 8);
  const head = chunk('IHDR', header(type, depth, interlace));
  const start = [head, ...(type === 3 ? [chunk('PLTE', palette)] : [])];
  const part = Math.ceil(packed.length / 3);
  const cut = [0, 1, 2].map((i) => packed.subarray(i * part, (i + 1) * part));
  const pixels = cut.map((data) => chunk('IDAT', data));
  const body = Buffer.concat(pixels);
  const data = (name: string, ...parts: Buffer[]) => write(name, ...start, ...parts.map((p) => chunk('IDAT', p)), end);
  const whole = file(...start, body, end);

  await record(`${kind}: nothing wrong`, whole);
  for (const [name, set] of Object.entries(extras)) {
    // 16 bits with a profile are not converted here: see doc.go.
    if (depth === 16 && /profile|iCCP/.test(name)) continue;
    await write(`${name} before the pixels`, ...start, ...set, body, end);
    if (type === 3) await write(`${name} before the palette`, head, ...set, chunk('PLTE', palette), body, end);
    if (type === 2) await write(`${name} after the pixels`, ...start, body, ...set, end);
  }

  // Checksums.
  await write('wrong checksum of the header', bad('IHDR', header(type, depth, interlace)), ...start.slice(1), body, end);
  await write('wrong checksum of the first pixels', ...start, bad('IDAT', cut[0]), pixels[1], pixels[2], end);
  await write('wrong checksum of the last pixels', ...start, pixels[0], pixels[1], bad('IDAT', cut[2]), end);
  await write('wrong checksum of the end', ...start, body, bad('IEND'));
  const adler = Buffer.from(packed.subarray(-4));
  adler[1] ^= 9;
  await data('wrong checksum in the stream', packed.subarray(0, -4), adler);
  await data('wrong checksum in the same chunk', Buffer.concat([packed.subarray(0, -4), adler]));
  await data('wrong checksum in two chunks', Buffer.concat([packed.subarray(0, -4), adler.subarray(0, 2)]), adler.subarray(2));
  await data('no checksum in the stream', packed.subarray(0, -4));
  await data('half a checksum in the stream', packed.subarray(0, -2));

  // More pixels than there should be, or fewer.
  await data('a byte more', zlib.deflateSync(Buffer.concat([rows, none, Buffer.alloc(1)])));
  await data('many rows more', zlib.deflateSync(Buffer.concat([rows, Buffer.alloc(200_000, 5)])));
  await data('a byte less', zlib.deflateSync(rows.subarray(0, -1)));
  await data('half of the rows', zlib.deflateSync(rows.subarray(0, rows.length >> 1)));
  await data('a stream without an end', open);
  await data('a stream that ends too early', packed.subarray(0, -10));
  await data('a chunk is missing', cut[0], cut[1]);
  await data('garbage behind the stream', Buffer.concat([packed, junk]));
  await data('garbage in another chunk', packed, junk);
  await data('garbage instead of an end', Buffer.concat([open, Buffer.alloc(20, 255)]));
  await data('garbage instead of an end in another chunk', open, Buffer.alloc(20, 255));
  await data('garbage behind more rows', Buffer.concat([zlib.deflateSync(Buffer.concat([rows, Buffer.alloc(9)]), { finishFlush: zlib.constants.Z_SYNC_FLUSH }), Buffer.alloc(20, 255)]));
  await data('empty chunks', none, cut[0], none, cut[1], cut[2], none);
  await write('garbage with a wrong checksum behind the pixels', ...start, body, bad('IDAT', junk), end);
  await write('text between the pixels', ...start, pixels[0], note, pixels[1], pixels[2], end);
  await write('text before the last checksum', ...start, chunk('IDAT', packed.subarray(0, -4)), note, chunk('IDAT', packed.subarray(-4)), end);
  await write('one row less in the header', chunk('IHDR', header(type, depth, interlace, { h: height - 1 })), ...start.slice(1), body, end);
  await write('one row more in the header', chunk('IHDR', header(type, depth, interlace, { h: height + 1 })), ...start.slice(1), body, end);

  // Files that lost their end, or got more.
  for (const missing of [4, 5, 8, 12, 13, 16, 17, 18, 30, whole.length >> 1]) await record(`${kind}: ${missing} bytes are missing`, whole.subarray(0, -missing));
  if (type === 2) {
    // Longer than libspng reads at once.
    const long = file(...start, chunk('IDAT', zlib.deflateSync(Buffer.concat([rows, Buffer.alloc(9000)]), { level: 0 })));
    for (const missing of [0, 4, 5, 500]) await record(`${kind}: ${missing} bytes of a long chunk are missing`, long.subarray(0, long.length - missing));
  }
  await write('no end but text', ...start, body, note);
  await write('garbage before the end', ...start, body, junk, end);
  await write('zeros instead of the end', ...start, body, Buffer.alloc(64));
  await write('garbage behind the end', ...start, body, end, junk);
  await write('another image behind the end', ...start, body, end, whole);
  await write('an end with content', ...start, body, chunk('IEND', junk));
  await write('an end before the pixels', ...start, end, body, end);
  await write('text before the header', note, ...start, body, end);
  await write('an image for iOS', chunk('CgBI', Buffer.from([0x50, 0, 0x20, 2])), ...start, body, end);

  // Palettes, the transparent color, and what depends on them.
  const size = { 0: 2, 2: 6, 3: 5, 6: 6 }[type];
  const clear = Buffer.concat(Array.from({ length: size >> 1 }, (_, k) => u16(depth === 16 ? rows.readUInt16BE(1 + 2 * k) : type === 0 ? 1 : rows[1 + k])));
  const alpha = type === 3 ? Buffer.from([0, 60, 120, 180, 240]) : clear;
  const see = (...data: Buffer[]) => data.map((d) => chunk('tRNS', d));
  await write('a clear color', ...start, ...see(alpha), body, end);
  await write('a clear color with more bits', ...start, ...see(type === 3 ? alpha : Buffer.concat([...clear].map((b, i) => Buffer.from([i % 2 ? b : b | 0xF0])))), body, end);
  await write('no content for a clear color, then a good one', ...start, ...see(none, alpha), body, end);
  await write('a long clear color, then a good one', ...start, ...see(Buffer.alloc(300), alpha), body, end);
  await write('two clear colors', ...start, ...see(alpha, Buffer.alloc(size, 1)), body, end);
  await write('a clear color with a wrong checksum', ...start, bad('tRNS', alpha), body, end);
  await write('a clear color with a wrong checksum, then a good one', ...start, bad('tRNS', alpha), ...see(alpha), body, end);
  await write('a clear color behind the pixels', ...start, body, ...see(alpha), end);
  const colors = chunk('PLTE', palette);
  const reversed = chunk('PLTE', Buffer.from(palette).reverse());
  const back = Buffer.alloc({ 0: 2, 2: 6, 3: 1, 6: 6 }[type]);
  await write('no palette', head, body, end);
  await write('a palette behind the pixels', head, body, colors, end);
  await write('two palettes', head, colors, reversed, body, end);
  await write('a shorter second palette', head, colors, chunk('PLTE', palette.subarray(33)), body, end);
  await write('a palette with a wrong checksum', head, bad('PLTE', palette), body, end);
  for (const length of [0, 9, 16, 768, 771]) await write(`a palette of ${length} bytes`, head, chunk('PLTE', Buffer.alloc(length, palette)), body, end);
  for (const [name, some] of Object.entries({ 'a clear color': chunk('tRNS', alpha), 'a clear color with a wrong checksum': bad('tRNS', alpha), 'a background': chunk('bKGD', back), 'a histogram': chunk('hIST', Buffer.alloc(32)) })) {
    await write(`${name} before the palette`, head, some, colors, body, end);
    await write(`${name} between two palettes`, head, colors, some, reversed, body, end);
  }

  // The rows and the start of the stream.
  for (const [filter, y] of [[5, 0], [200, 9]] as const) {
    const wrong = Buffer.from(rows);
    wrong[interlace ? 0 : y * stride] = filter;
    await data(`filter ${filter}`, zlib.deflateSync(wrong));
  }
  const changed = (at: number, to: number, check = true) => {
    const out = Buffer.from(packed);
    out[at] = to;
    if (check) out[1] += (31 - (out.readUInt16BE(0) % 31)) % 31;
    return out;
  };
  await data('a stream with a wrong header', changed(0, 0x79, false));
  await data('a stream with a small window', changed(0, 0x18));
  await data('a stream with a dictionary', changed(1, 0x20));
  await data('a stream without a header', zlib.deflateRawSync(rows));
  await data('a stream with an error', changed(packed.length >> 1, packed[packed.length >> 1] ^ 0x55, false));

  for (const [name, more] of Object.entries({ 'no width': { w: 0 }, 'no height': { h: 0 }, 'another method': { method: 1 }, 'another set of filters': { filter: 1 } }))
    await write(`a header with ${name}`, chunk('IHDR', header(type, depth, interlace, more)), ...start.slice(1), body, end);
  await write('a header with another order', chunk('IHDR', header(type, depth, 2)), ...start.slice(1), body, end);
  await write('a header of 14 bytes', chunk('IHDR', Buffer.concat([header(type, depth, interlace), Buffer.alloc(1)])), ...start.slice(1), body, end);
}
for (const [type, depth] of [[2, 4], [3, 16], [4, 4], [6, 2], [1, 8], [5, 8], [0, 3], [7, 8]])
  await record(`type ${type} with ${depth} bits`, file(chunk('IHDR', header(type, depth)), chunk('PLTE', palette), chunk('IDAT', zlib.deflateSync(Buffer.alloc(9000))), end));
