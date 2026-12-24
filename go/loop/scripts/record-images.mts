/**
 * Records what LobeHub's server makes of images over the inline limits: the
 * format, the size, the color in the middle of each quarter, and hashes of the
 * file and its pixels. Large sources are not stored. The test draws them again
 * with the same numbers.
 *
 *   tsx loop/scripts/record-images.mts > images.jsonl
 *
 * It has to run on x86-64, for example in a container, because the libraries
 * inside sharp round differently on arm64.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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
const describe = async (base64: string) => {
  const file = Buffer.from(base64, 'base64');
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => [...data.subarray((Math.floor(info.height * y) * info.width + Math.floor(info.width * x)) * 4).subarray(0, 4)];
  return { colors: [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)], bytes: file.length, height: info.height, pixels: hash(data), sha256: hash(file), width: info.width };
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
