/**
 * Records what LobeHub's server makes of images over the inline limits: the
 * format, the size, the color in the middle of each quarter, and hashes of the
 * file and its pixels. Large sources are not stored. The test draws them again
 * with the same numbers.
 *
 *   tsx loop/scripts/record-images.mts > images.jsonl
 *
 * It has to run on x86-64, for example in a container or with Rosetta, because
 * the libraries inside sharp round differently on arm64. They have code for
 * several instruction sets. The results were the same with SSE4 and with AVX2.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

if (process.arch !== 'x64') throw new Error('Record the images on x86-64: sharp rounds differently elsewhere.');
const root = path.resolve(import.meta.dirname, '../../..');
const sharp = createRequire(path.resolve(root, 'package.json'))('sharp');
const { sharpInlineImageNormalizer } = await import(
  pathToFileURL(path.resolve(root, 'apps/server/src/modules/ModelRuntime/inlineImageNormalizer.ts')).href
);

/** Red, green, blue and white quarters, so that a turn shows. */
const quarters = (width: number, height: number, alpha = 255) => {
  const data = Buffer.alloc(width * height * 4);
  const colors = [[220, 30, 30], [30, 200, 40], [40, 40, 210], [250, 250, 250]];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data.set([...colors[(y * 2 >= height ? 2 : 0) + (x * 2 >= width ? 1 : 0)], y * 2 >= height ? alpha : 255], (y * width + x) * 4);
  return sharp(data, { raw: { channels: 4, height, width } });
};
/** Something that does not compress well. */
const noise = (width: number, height: number) => {
  let seed = 7;
  const data = Buffer.alloc(width * height * 3);
  for (let i = 0; i < data.length; i++) data[i] = (seed = (seed * 48_271) % 2_147_483_647) & 127;
  return sharp(data, { raw: { channels: 3, height, width } });
};
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
/** The pixels per meter in a PNG, the same in both directions. */
const density = (file: Buffer) => {
  const at = file.indexOf('pHYs');
  return at < 0 ? {} : { density: file.readUInt32BE(at + 4) };
};
const describe = async (base64: string) => {
  const file = Buffer.from(base64, 'base64');
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => [...data.subarray((Math.floor(info.height * y) * info.width + Math.floor(info.width * x)) * 4).subarray(0, 4)];
  return { colors: [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)], bytes: file.length, ...density(file), height: info.height, pixels: hash(data), sha256: hash(file), width: info.width };
};
const record = async (name: string, mime: string, source: Buffer, maxLongEdge: number, maxBase64Bytes = 1e9, quiet = false, drawing?: object) => {
  const image = { base64: source.toString('base64'), mimeType: mime };
  const out = await sharpInlineImageNormalizer(image, { maxBase64Bytes, maxLongEdge });
  const same = out.base64 === image.base64;
  if (!quiet) process.stdout.write(`${JSON.stringify({ kind: 'image', maxBase64Bytes, maxLongEdge, mime, name, out: { mime: out.mimeType, same, ...(await describe(out.base64)) }, ...(drawing ? { drawing } : { source: image.base64 }) })}\n`);
  return out.base64.length;
};

for (const [width, height] of [[300, 200], [200, 300], [333, 100], [999, 3], [101, 77], [100, 60]])
  await record(`${width}x${height}`, 'image/png', await quarters(width, height).png().toBuffer(), 100);
for (let orientation = 1; orientation <= 8; orientation++) {
  const source = quarters(300, 200).withMetadata({ orientation });
  await record(`jpeg turned ${orientation}`, 'image/jpeg', await source.clone().jpeg().toBuffer(), 100);
}
for (const format of ['png', 'webp', 'tiff'] as const) {
  const source = quarters(300, 200).withMetadata({ orientation: 6 }).toFormat(format, format === 'tiff' ? { compression: 'lzw' } : {});
  await record(`${format} turned 6`, `image/${format}`, await source.toBuffer(), 100);
}
await record('jpeg called png', 'image/png', await quarters(300, 200).jpeg().toBuffer(), 100);
await record('gif', 'image/gif', await quarters(300, 200).gif().toBuffer(), 100);
await record('lossless webp', 'image/webp', await quarters(300, 200).webp({ lossless: true }).toBuffer(), 100);
await record('clear png', 'image/png', await quarters(300, 200, 0).png().toBuffer(), 100);
await record('half clear png', 'image/png', await quarters(300, 200, 128).png().toBuffer(), 100);
await record('half clear webp', 'image/webp', await quarters(300, 200, 128).webp().toBuffer(), 100);
await record('half clear png called jpeg', 'image/jpeg', await quarters(300, 200, 128).png().toBuffer(), 100);
const frames = await Promise.all([0, 1].map((i) => (i ? noise(300, 200).blur(9).png() : quarters(300, 200).png()).toBuffer()));
for (const format of ['webp', 'gif'] as const)
  await record(`moving ${format}`, `image/${format}`, await sharp(frames, { join: { animated: true } })[format]().toBuffer(), 100);
const clear = await Promise.all([0, 1].map((i) => quarters(300, 200, i ? 255 : 128).png().toBuffer()));
await record('moving half clear webp', 'image/webp', await sharp(clear, { join: { animated: true } }).webp().toBuffer(), 100);

// Each limit lies between two steps of the ladder.
const loud = await noise(150, 100).jpeg({ quality: 95 }).toBuffer();
const sizes = [await record('ladder', 'image/jpeg', loud, 100)];
for (let step = 0; step < 6; step++) {
  // The next smaller result is found by allowing one byte less.
  const size = await record('', 'image/jpeg', loud, 100, sizes.at(-1)! - 1, true);
  if (size >= sizes.at(-1)!) break;
  sizes.push(size);
}
for (let step = 1; step < sizes.length; step++)
  await record(`step ${step}`, 'image/jpeg', loud, 100, Math.floor((sizes[step - 1] + sizes[step]) / 2));
await record('no step is enough', 'image/jpeg', loud, 100, 10);
await record('small enough edge, too many bytes', 'image/png', await noise(50, 30).png().toBuffer(), 100, 2500);

/** The same numbers as drawing in picture_test.go. */
const draw = (look: 'photo' | 'screen', width: number, height: number, channels: 3 | 4, seed: number) => {
  const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  const data = Buffer.alloc(width * height * channels, 255);
  const set = (x: number, y: number, color: number[]) => x < width && y < height && data.set(color, (y * width + x) * channels);
  if (look === 'screen') {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(x, y, x < Math.floor(width / 5) ? [32, 34, 40] : [250, 250, 252]);
    // Lines of made-up letters.
    for (let top = 4; top < height; top += 18) {
      const [end, color] = [random(width), [[36, 41, 47], [3, 102, 214], [215, 58, 73]][random(3)]];
      for (let left = 8; left < end; left += 7) {
        if (random(6) === 0) continue;
        const letter = random(1 << 30);
        for (let i = 0; i < 30; i++)
          if ((letter >> i) & 1) for (const down of [0, 1]) set(left + (i % 5), top + Math.floor(i / 5) * 2 + down, color);
      }
    }
  } else {
    // Soft colors between the points of a grid, with some grain.
    const across = (width >> 4) + 2;
    const grid = Array.from({ length: across * ((height >> 4) + 2) * 3 }, () => 40 + random(180));
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const [a, b, grain] = [x & 15, y & 15, random(9) - 4];
        const at = (i: number, j: number, k: number) => grid[(((y >> 4) + j) * across + (x >> 4) + i) * 3 + k];
        set(x, y, [0, 1, 2].map((k) => ((at(0, 0, k) * (16 - a) * (16 - b) + at(1, 0, k) * a * (16 - b) + at(0, 1, k) * (16 - a) * b + at(1, 1, k) * a * b) >> 8) + grain));
      }
  }
  // Clearer to the right.
  if (channels === 4) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[(y * width + x) * 4 + 3] = 255 - Math.floor((x * 256) / width);
  return sharp(data, { raw: { channels, height, width } });
};
const drawn = async (name: string, mime: string, look: 'photo' | 'screen', width: number, height: number, channels: 3 | 4, maxLongEdge: number, maxBase64Bytes?: number) =>
  record(name, mime, await draw(look, width, height, channels, 7).png().toBuffer(), maxLongEdge, maxBase64Bytes, false, { channels, height, look, seed: 7, width });
await drawn('drawn screen', 'image/png', 'screen', 2880, 1800, 3, 2000);
await drawn('drawn photo', 'image/png', 'photo', 2600, 1950, 3, 2000);
await drawn('drawn long screen', 'image/png', 'screen', 900, 7001, 3, 2000);
await drawn('drawn clear screen', 'image/png', 'screen', 2101, 1403, 4, 2000);
await drawn('drawn clear photo', 'image/png', 'photo', 1201, 803, 4, 500);
// libvips finds the places of the samples anew every 128 columns. The rounding
// in between shows only in images as wide as these.
for (const width of [16_005, 16_025, 16_383]) await drawn(`drawn photo of ${width} columns`, 'image/png', 'photo', width, 120, 3, 2000);
for (const format of ['jpeg', 'webp']) {
  await drawn(`drawn photo called ${format}`, `image/${format}`, 'photo', 2401, 1600, 3, 2000);
  await drawn(`drawn clear screen called ${format}`, `image/${format}`, 'screen', 1201, 803, 4, 500);
}
// The limits stop at every step of the ladder.
for (const [step, limit] of [3_500_000, 130_000, 100_000, 60_000, 37_000, 24_000].entries()) await drawn(`drawn step ${step}`, 'image/png', 'photo', 1500, 1100, 3, 1000, limit);

const small = (look: 'photo' | 'screen', channels: 3 | 4 = 3) => draw(look, 301, 203, channels, 11);
const gray = (channels: 1 | 2) => {
  const data = Buffer.from(Array.from({ length: 301 * 203 * channels }, (_, i) => (i * 7 + (i >> 9) * 31) & 255));
  return sharp(data, { raw: { channels, height: 203, width: 301 } }).toColourspace('b-w');
};
const sources: Record<string, [string, any]> = {
  'gray png': ['png', gray(1).png()],
  'gray png with alpha': ['png', gray(2).png()],
  'opaque png with alpha': ['png', small('screen').ensureAlpha().png()],
  'palette png': ['png', small('screen').png({ palette: true })],
  'clear palette png': ['png', small('screen', 4).png({ colors: 32, palette: true })],
  'png of 16 bits': ['png', small('screen').toColourspace('rgb16').linear(0.9, 7).png()],
  'png with a density': ['png', small('screen').withMetadata({ density: 144 }).png()],
  'gif of letters': ['gif', small('screen').gif()],
  'jpeg 4:2:0': ['jpeg', small('photo').jpeg({ quality: 80 })],
  'jpeg 4:4:4': ['jpeg', small('screen').jpeg({ chromaSubsampling: '4:4:4', quality: 90 })],
  'progressive jpeg': ['jpeg', small('photo').jpeg({ progressive: true })],
  'gray jpeg': ['jpeg', gray(1).jpeg({ quality: 60 })],
  'lossless webp of letters': ['webp', small('screen').webp({ lossless: true })],
  'clear lossless webp': ['webp', small('screen', 4).webp({ lossless: true })],
  'webp of letters': ['webp', small('screen').webp({ quality: 80 })],
  'clear webp': ['webp', small('photo', 4).webp({ quality: 80 })],
};

/** A profile with other colors than sRGB and a table for its curves. */
const profile = () => {
  const curve = Buffer.alloc(12 + 2 * 256);
  curve.write('curv');
  curve.writeUInt32BE(256, 8);
  for (let i = 0; i < 256; i++) curve.writeUInt16BE(Math.round((i / 255) ** 1.8 * 65_535), 12 + 2 * i);
  const xyz = (values: number[]) => {
    const data = Buffer.alloc(20);
    data.write('XYZ ');
    for (const [i, value] of values.entries()) data.writeInt32BE(value, 8 + 4 * i);
    return data;
  };
  const tags = { bTRC: curve, bXYZ: xyz([10_296, 4363, 51_385]), gTRC: curve, gXYZ: xyz([19_135, 45_367, 2745]), rTRC: curve, rXYZ: xyz([33_759, 15_807, -69]), wtpt: xyz([63_190, 65_536, 54_061]) };
  const names = Object.keys(tags) as (keyof typeof tags)[];
  const head = Buffer.alloc(132 + 12 * names.length);
  head.writeUInt32BE(0x02_10_00_00, 8);
  head.write('mntrRGB XYZ ', 12);
  head.write('acsp', 36);
  for (const [i, value] of [63_190, 65_536, 54_061].entries()) head.writeInt32BE(value, 68 + 4 * i);
  head.writeUInt32BE(names.length, 128);
  let at = head.length;
  for (const [i, name] of names.entries()) {
    head.write(name, 132 + 12 * i);
    head.writeUInt32BE(at, 136 + 12 * i);
    head.writeUInt32BE(tags[name].length, 140 + 12 * i);
    at += tags[name].length;
  }
  head.writeUInt32BE(at, 0);
  return Buffer.concat([head, ...names.map((name) => tags[name])]);
};
const folder = await mkdtemp(path.join(os.tmpdir(), 'images-'));
await writeFile(path.join(folder, 'table.icc'), profile());
for (const [name, icc] of [['p3', 'p3'], ['sRGB', 'srgb'], ['a table', path.join(folder, 'table.icc')]]) {
  sources[`png with ${name} colors`] = ['png', small('screen').withIccProfile(icc).png()];
  sources[`jpeg with ${name} colors`] = ['jpeg', small('photo').withIccProfile(icc).jpeg()];
}
sources['clear webp with p3 colors'] = ['webp', small('screen', 4).withIccProfile('p3').webp({ lossless: true })];
for (const [name, [format, image]] of Object.entries(sources)) {
  const source = await image.toBuffer();
  for (const edge of [251, 88, 31]) await record(`${name} to ${edge}`, `image/${format}`, source, edge);
}
await rm(folder, { recursive: true });

// What sharp wrote always states a density and has no chunks of others. So these
// files are put together here.
const u16 = (value: number) => Buffer.from([value >> 8, value & 255]);
const u32 = (value: number) => Buffer.from([value >>> 24, (value >> 16) & 255, (value >> 8) & 255, value & 255]);
const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  return Buffer.concat([u32(data.length), body, u32(zlib.crc32(body))]);
};
const phys = (x: number, y: number, unit: number) => chunk('pHYs', Buffer.concat([u32(x), u32(y), Buffer.from([unit])]));
interface Plain {
  at: (x: number, y: number) => number[];
  before?: Buffer[];
  behind?: Buffer[];
  depth?: number;
  height: number;
  interlaced?: boolean;
  type?: 0 | 2 | 3 | 4 | 6;
  width: number;
}
/** A PNG whose rows use all filters in turn. */
const plainPNG = ({ width, height, type = 2, depth = 8, interlaced = false, before = [], behind = [], at }: Plain) => {
  const bands = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const size = Math.max(1, (bands * depth) >> 3);
  const rows: Buffer[] = [];
  const passes = interlaced ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  for (const [left, top, right, down] of passes) {
    if (left >= width) continue;
    const across = Math.ceil((width - left) / right);
    let above = Buffer.alloc(Math.ceil((across * bands * depth) / 8));
    for (let y = top; y < height; y += down) {
      const row = Buffer.alloc(above.length);
      for (let x = 0; x < across; x++)
        for (const [k, value] of at(left + x * right, y).entries()) {
          const i = x * bands + k;
          if (depth === 16) row.writeUInt16BE(value, 2 * i);
          else row[(i * depth) >> 3] |= value << (8 - depth - ((i * depth) & 7));
        }
      const filter = depth < 8 || type === 3 ? 0 : rows.length % 5;
      const out = Buffer.alloc(1 + row.length, filter);
      for (let i = 0; i < row.length; i++) {
        const [a, b, c] = [row[i - size] ?? 0, above[i], above[i - size] ?? 0];
        const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
        out[1 + i] = row[i] - [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      }
      rows.push(out);
      above = row;
    }
  }
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1A\n', 'latin1'),
    chunk('IHDR', Buffer.concat([u32(width), u32(height), Buffer.from([depth, type, 0, 0, interlaced ? 1 : 0])])),
    ...before, chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), ...behind, chunk('IEND', Buffer.alloc(0)),
  ]);
};
/** Letters on a page, in which the last band is clear, half clear and not clear. */
const page = (width: number, bands: number, most: number) => (x: number, y: number) =>
  Array.from({ length: bands }, (_, k) => {
    if (bands % 2 === 0 && k === bands - 1) return x < width / 3 ? 0 : x < width / 2 ? most >> 1 : most;
    return ((x * 7919) ^ (y * 104_729)) % 176 < 16 ? most >> (k + 1) : most - (x < width / 5 ? most >> 1 : (k * y * most) >> 9);
  });
const palette = (depth: number) => chunk('PLTE', Buffer.from(Array.from({ length: 3 << depth }, (_, i) => (i * 53 + 17) & 255)));

// The two images with which the comparison of whole requests found the density.
for (const width of [2400, 2500])
  await record(`plain ${width}x40`, 'image/png', plainPNG({ at: (x) => [0, 1, 2].map((k) => ((x * 3 + k) * 7) % 256), height: 40, width }), 2000);
for (const [width, height, edge] of [[4000, 7, 2000], [7000, 1, 2000], [1, 3000, 2000], [2001, 60, 2000], [77, 1503, 1500], [640, 480, 100], [64, 64, 33]])
  await record(`plain ${width}x${height}`, 'image/png', plainPNG({ at: page(width, 3, 255), height, width }), edge);
const kinds: [0 | 2 | 3 | 4 | 6, number, number[]][] = [[0, 1, [1, 2, 4, 8, 16]], [2, 3, [8, 16]], [3, 1, [1, 2, 4, 8]], [4, 2, [8, 16]], [6, 4, [8, 16]]];
for (const [type, bands, depths] of kinds)
  for (const depth of depths) {
    const plain: Plain = { at: page(97, bands, 2 ** depth - 1), before: type === 3 ? [palette(depth)] : [], depth, height: 61, type, width: 97 };
    const name = `plain ${{ 0: 'gray', 2: 'colors', 3: 'palette', 4: 'gray and alpha', 6: 'colors and alpha' }[type]} of ${depth} bits`;
    for (const edge of [80, 23]) await record(`${name} to ${edge}`, 'image/png', plainPNG(plain), edge);
    await record(`${name}, interlaced`, 'image/png', plainPNG({ ...plain, interlaced: true }), 41);
    if (type === 4 || type === 6) continue;
    const clear = type === 3 ? Buffer.from([0, 128, 255, 7].slice(0, 2 ** depth)) : Buffer.concat(plain.at(90, 1).map(u16));
    await record(`${name}, one clear`, 'image/png', plainPNG({ ...plain, before: [...plain.before!, chunk('tRNS', clear)] }), 41);
  }

/** Resolution and orientation as in a camera's file: a TIFF without a picture. */
const exif = (x?: number[], y?: number[], unit?: number, orientation?: number) => {
  const [entries, values]: Buffer[][] = [[], []];
  const count = [x, y, unit, orientation].filter(Boolean).length;
  const entry = (tag: number, type: number, value: Buffer) => entries.push(Buffer.concat([u16(tag), u16(type), u32(1), value]));
  if (orientation) entry(0x112, 3, Buffer.concat([u16(orientation), u16(0)]));
  for (const [tag, value] of [[0x11A, x], [0x11B, y]] as const)
    if (value) {
      entry(tag, 5, u32(14 + 12 * count + 8 * values.length));
      values.push(Buffer.concat(value.map(u32)));
    }
  if (unit) entry(0x128, 3, Buffer.concat([u16(unit), u16(0)]));
  return Buffer.concat([Buffer.from('MM\0*\0\0\0\x08', 'latin1'), u16(count), ...entries, u32(0), ...values]);
};
const exifs: Record<string, Buffer> = {
  'an EXIF resolution': exif([300, 1], [200, 1], 2),
  'an EXIF resolution per centimeter': exif([118, 1], [118, 1], 3),
  'an EXIF resolution without a unit': exif([721, 10], [721, 10]),
  'an EXIF resolution of pixels': exif([300, 1], [300, 1], 1),
  'an EXIF resolution of zero': exif([0, 1], [0, 1], 2),
  'an EXIF resolution divided by zero': exif([72, 0], [72, 0], 2),
  'half an EXIF resolution': exif([300, 1], undefined, 2),
  'an EXIF orientation': exif(undefined, undefined, undefined, 6),
};
const small31 = { at: page(31, 3, 255), height: 17, width: 31 };
const dense: Record<string, Partial<Plain>> = {
  'the density of a screen': { before: [phys(5669, 5669, 1)] },
  'two densities': { before: [phys(2835, 5000, 1)] },
  'a density without a unit': { before: [phys(3, 3, 0)] },
  'a density of zero': { before: [phys(0, 6000, 1)] },
  'a density out of range': { before: [phys(4_000_000_000, 4_000_000_000, 1)] },
  'a density that overflows': { before: [phys(5_000_000, 5_000_000, 0)] },
  'a density of an unknown unit': { before: [phys(7, 7, 2)] },
  'a density behind the pixels': { behind: [phys(5000, 5000, 1)] },
  'an EXIF orientation behind the pixels': { behind: [chunk('eXIf', exifs['an EXIF orientation'])] },
  'other chunks': { before: [chunk('sRGB', Buffer.from([0])), chunk('gAMA', u32(100_000)), chunk('tEXt', Buffer.from('a\0b'))] },
};
for (const [name, block] of Object.entries(exifs)) {
  dense[name] = { before: [chunk('eXIf', block)] };
  dense[`a density and ${name}`] = { before: [phys(5000, 5000, 1), chunk('eXIf', block)] };
}
for (const [name, more] of Object.entries(dense)) await record(`png with ${name}`, 'image/png', plainPNG({ ...small31, ...more }), 20);

// The type that comes with an image is not always its own. sharp then writes a PNG.
const segment = (marker: number, data: Buffer) => Buffer.concat([Buffer.from([0xFF, marker]), u16(data.length + 2), data]);
const jfif = (unit: number, x: number, y: number) => segment(0xE0, Buffer.concat([Buffer.from('JFIF\0\x01\x01', 'latin1'), Buffer.from([unit]), u16(x), u16(y), u16(0)]));
const app1 = (block: Buffer) => segment(0xE1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), block]));
let bareJPEG: Buffer = await sharp({ create: { background: '#456', channels: 3, height: 17, width: 31 } }).jpeg().toBuffer();
while (bareJPEG[3] >> 4 === 0xE) bareJPEG = Buffer.concat([bareJPEG.subarray(0, 2), bareJPEG.subarray(4 + bareJPEG.readUInt16BE(4))]);
const headed: Record<string, Buffer[]> = {
  'no density': [],
  'a density without a unit': [jfif(0, 2, 3)],
  'a density per inch': [jfif(1, 300, 200)],
  'a density per centimeter': [jfif(2, 118, 118)],
  'a density of one': [jfif(1, 1, 300)],
  'a density of zero': [jfif(1, 0, 0)],
};
for (const [name, block] of Object.entries(exifs)) headed[`a density and ${name}`] = [jfif(1, 96, 96), app1(block)];
for (const [name, segments] of Object.entries(headed))
  await record(`jpeg called png with ${name}`, 'image/png', Buffer.concat([Buffer.from([0xFF, 0xD8]), ...segments, bareJPEG.subarray(2)]), 20);
const tiffs: Record<string, [number, number, 'cm' | 'inch']> = { 'a density per centimeter': [3, 4, 'cm'], 'a density per inch': [11.811, 11.811, 'inch'] };
for (const [name, [xres, yres, resolutionUnit]] of Object.entries(tiffs))
  await record(`tiff with ${name}`, 'image/tiff', await sharp(plainPNG(small31)).tiff({ compression: 'lzw', resolutionUnit, xres, yres }).toBuffer(), 20);
await record('webp called png with an EXIF resolution', 'image/png', await sharp(plainPNG(small31)).withExif({ IFD0: { ResolutionUnit: '2', XResolution: '300/1', YResolution: '300/1' } }).webp({ lossless: true }).toBuffer(), 20);

// The ladder for a PNG with and without an alpha channel, and one that only has too many bytes.
for (const type of [2, 6] as const) {
  const plain = plainPNG({ at: page(150, type === 6 ? 4 : 3, 255), height: 101, type, width: 150 });
  const sizes = [await record('', 'image/png', plain, 100, 1e9, true)];
  for (let step = 0; step < 5; step++) {
    const size = await record('', 'image/png', plain, 100, sizes.at(-1)! - 1, true);
    if (size >= sizes.at(-1)!) break;
    sizes.push(size);
  }
  for (const [step, size] of sizes.entries()) await record(`png of type ${type}, step ${step}`, 'image/png', plain, 100, size);
}
const grain = plainPNG({ at: (x, y) => [0, 1, 2].map((k) => (Math.imul(x * 3 + k + y * 1009, 48_271) >>> 7) & 255), height: 50, width: 80 });
for (const limit of [9000, 5000]) await record(`png of ${limit} bytes`, 'image/png', grain, 100, limit);

// Claude and others take no AVIF, so sharp makes a PNG of one over the limits.
const avifs: Record<string, any> = {
  'avif 4:2:0': small('photo').avif({ chromaSubsampling: '4:2:0' }),
  'avif 4:4:4': small('photo').avif(),
  'clear avif': small('photo', 4).avif(),
  'opaque avif with alpha': small('photo').ensureAlpha().avif(),
  'gray avif': small('photo').grayscale().avif(),
  'avif with p3 colors': quarters(300, 200).removeAlpha().withIccProfile('p3').avif(),
};
for (let turn = 1; turn <= 8; turn++) avifs[`avif turned ${turn}`] = quarters(300, 200).removeAlpha().withMetadata({ orientation: turn }).avif();
for (const [name, image] of Object.entries(avifs)) await record(`${name} to 100`, 'image/avif', await image.toBuffer(), 100);
const page420 = await avifs['avif 4:2:0'].toBuffer();
await record('avif with the brand mif1 to 100', 'image/avif', Buffer.concat([page420.subarray(0, 8), Buffer.from('mif1'), page420.subarray(12)]), 100);
