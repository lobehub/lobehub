/**
 * Records how the JavaScript engine and LobeHub's helpers treat small values,
 * as the reference for agent/js and the media code of loop/provider.
 *
 *   tsx loop/scripts/record-vectors.mts <seed> <count> > vectors.jsonl
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '../../..');
const [seed, count] = process.argv.slice(2);
const load = (file: string) => import(pathToFileURL(path.resolve(root, file)).href);
const { resolveImageMimeTypeFromBase64, resolveMimeTypeFromBytes } = await load('packages/utils/src/imageMimeType.ts');
const { planImageOmissions } = await load('packages/model-runtime/src/core/contextBuilders/inlineImageBudget.ts');

let state = Number(seed) >>> 0;
const random = () => {
  state = (state + 0x6d_2b_79_f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const int = (max: number) => Math.floor(random() * max);
const pick = <T,>(items: readonly T[]) => items[int(items.length)];
const emit = (kind: string, input: unknown, output: unknown) =>
  process.stdout.write(JSON.stringify({ kind, input, output: output ?? null }) + '\n');

// JSON.parse followed by JSON.stringify, null when it does not parse.
const PIECES = [
  '{', '}', '[', ']', ',', ':', '"a"', '"2"', '"1"', '"01"', '"__proto__"', ' ', '\t', '\n', '\u00a0', 'true', 'false', 'null', '0', '-0',
  '01', '1.', '.5', '-', '1e3', '1E+2', '1e-7', '1e21', '1e400', '123456789012345678901', '0.1', '5e-324', '1.7976931348623157e308',
  '"\\u0041"', '"\\ud83d"', '"\\ud83d\\ude00"', '"\\ude00\\ud83d"', '"\\x"', '"\\/\\b\\f\\n\\r\\t\\"\\\\"', '"\u007f\u2028é"', '"\u0001"', '"\\u00"', '"😀"', '"', "'a'",
];
const json = (text: string) => {
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return null;
  }
};
const value = (depth: number): string => {
  const kind = depth > 3 ? 1 : random();
  if (kind < 0.25) return `[${Array.from({ length: int(4) }, () => value(depth + 1)).join(',')}]`;
  if (kind < 0.55)
    return `{${Array.from({ length: int(5) }, () => `${pick(['"a"', '"b"', '"10"', '"9"', '"-1"', '"4294967295"', '"4294967294"', '"1.0"', '""', '"é"'])}:${value(depth + 1)}`).join(', ')}}`;
  if (kind < 0.8) return String((random() - 0.5) * 10 ** (int(60) - 30));
  return pick(PIECES.slice(6));
};
for (const piece of PIECES) emit('json', piece, json(piece));
for (let i = 0; i < Number(count); i++) {
  let text = value(0);
  if (random() < 0.2) {
    const at = int(text.length + 1);
    text = text.slice(0, at) + pick(PIECES) + text.slice(at + int(2));
  }
  emit('json', text, json(text));
}

// Media types, from bytes and from base64.
const u8 = (s: string) => Buffer.from(s, 'latin1');
const PNG = '\x89PNG\r\n\x1A\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0\0\0\0\0';
const HEADERS = [
  'BM', 'GIF89a', '\xFF\xD8\xFF\xE0', '\xFF\xD8\xFF\xF7', PNG, `${PNG}\0\0\0\x08acTL12345678crc!`, `${PNG}\0\0\0\x01IDATxcrc!`, `${PNG}\0\0\0\x02gAMAxxcrc!\0\0\0\x08acTL12345678crc!`,
  'RIFF\0\0\0\0WEBPVP8 ', 'RIFF\0\0\0\0WAVEfmt ', 'RIFF\0\0\0\0AVI LIST', 'RIFF\0\0\0\0QLCM', 'II*\0\x08\0\0\0', 'MM\0*\0\0\0\x08', '\0\0\x01\0\x01\0', '\0\0\x02\0',
  '%PDF-1.7\n', 'ID3\x03\0\0\0\0\0\0', '\xFF\xFB\x90d', '\xFF\xF1P\x80', 'OggS' + '\0'.repeat(24) + 'OpusHead', 'OggS' + '\0'.repeat(24) + '\x01vorbis\0', 'fLaC\0\0\0"',
  '\x1A\x45\xDF\xA3\x9FB\x86\x81\x01B\xF7\x81\x01B\xF2\x81\x04B\xF3\x81\x08B\x82\x84webmB\x87\x81\x04', '\x1A\x45\xDF\xA3\xA3B\x86\x81\x01B\xF7\x81\x01B\xF2\x81\x04B\xF3\x81\x08B\x82\x88matroskaB\x87\x81\x04',
  ...['avif', 'avis', 'mif1', 'msf1', 'heic', 'heix', 'hevc', 'hevx', 'qt  ', 'M4V ', 'M4A ', 'M4B ', 'isom', 'mp42', '3gp5', '3g2a', 'crx ', 'f4v ', 'F4A '].map((b) => `\0\0\0\x18ftyp${b}\0\0\0\0isom`),
  '\0\0\0\x08moov', '\0\0\0\x08free\0\0', '\0\0\0\x08mdat', '\0\0\0\x08wide', '<?xml version="1.0"?><svg/>', '<svg xmlns="x"/>', '8BPS\0\x01', '\xFF\x0A\0', '\0\0\0\x0CJXL \r\n\x87\n',
  '\0\0\x01\xBA!', '\0\0\x01\xBAD', '\0\0\x01\xB3!', 'FORM\0\0\0\0AIFF', 'FLV\x01\x05', 'PK\x03\x04', 'hello', '', '\0', '{"a":1}',
];
const DECLARED = ['image/png', 'image/jpg', 'IMAGE/JPEG; q=1', 'text/plain', '', ' image/webp ', 'application/octet-stream'];
for (let i = 0; i < Math.max(HEADERS.length, Number(count) / 5); i++) {
  let bytes = u8(HEADERS[i % HEADERS.length]);
  bytes = Buffer.concat([bytes, Buffer.alloc(pick([0, 1, 7, 40, 200, 5000]), pick([0, 32, 255]))]);
  if (i >= HEADERS.length && random() < 0.3) bytes = bytes.subarray(0, int(bytes.length));
  const mime = pick(DECLARED);
  const data = bytes.toString('base64');
  emit('bytes', { data, mime }, await resolveMimeTypeFromBytes(mime, bytes));
  emit('base64', { data, mime }, await resolveImageMimeTypeFromBase64(mime, data));
}

// The estimate that cuts output limits.
const { estimateTextTokens } = await load('packages/token-estimator/src/text.ts');
const LETTERS = [
  ...'abcXYZ019', ...'  \n\t\r\u00a0\ufeff\u2028', ...'.,!?;(){}[]<>:/\\|@#$%^&*+=`~_"-', ...'\'§¿“”…', ...'äÖß\u1e9e', ...'éÇœŸÆ', ...'łŻďŤ', ...'жЯё\u1c80', ...'αΣώ\u00b5\u1fbe',
  ...'中文、。ーかナｱ한글ㄱ\u1100\ua960\ud7b0\ud7a4\u31c0\u2e80', '😀', '👨\u200d👩', '👍🏽', '🇨🇳', '1\ufe0f\u20e3', '©', '\ud83d', '\ude00', '𠀀',
];
for (let i = 0; i < Number(count); i++) {
  const alphabet = Array.from({ length: 1 + int(6) }, () => pick(LETTERS));
  const text = Array.from({ length: int(30) }, () => (random() < 0.1 ? ' ' : pick(alphabet))).join('');
  emit('tokens', text, estimateTextTokens(text));
}

// Which images fit the request budget.
for (let i = 0; i < Number(count) / 10; i++) {
  const slots: any[] = [];
  const users: number[] = [];
  let anchor = -1;
  for (let message = 0; message < 1 + int(14); message++) {
    if (random() < 0.4) users.push((anchor = message));
    if (random() < 0.6)
      for (let n = 1 + int(3); n > 0; n--) slots.push({ bytes: int(60), messageIndex: message, userAnchorIndex: anchor });
  }
  const options = { lowWatermark: 0.6, maxImageBase64Bytes: 50, maxLongEdge: 2000, maxTotalBase64Bytes: 100 };
  emit('omit', { slots, users }, [...planImageOmissions(slots, options, users)].sort((a: any, b: any) => a - b));
}
