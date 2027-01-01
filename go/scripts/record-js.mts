/**
 * Records how JavaScript and LobeHub's small helpers treat text, dates and
 * patterns, as the reference for pkg/js.
 *
 *   TZ=UTC tsx scripts/record-js.mts <seed> <count> > js.jsonl
 */
import path from 'node:path';

import { legacy } from './legacy-modules.mts';

const root = path.resolve(import.meta.dirname, '../..');
const [seed, count] = process.argv.slice(2);
const load = legacy(root);
const { safeParsePartialJSON } = load('packages/context-engine/src/utils/safeParseJSON.ts');
const { stableJsonDigest } = load('packages/utils/src/stableJsonDigest.ts');
const { testLoadRuleRegexp } = load('packages/agent-templates/src/loadRuleRegexp.ts');

let state = Number(seed) >>> 0;
const random = () => {
  state = (state + 0x6d_2b_79_f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const int = (max: number) => Math.floor(random() * max);
const pick = <T,>(items: readonly T[]) => items[int(items.length)];
const some = <T,>(max: number, make: () => T) => Array.from({ length: int(max + 1) }, make);
const emit = (kind: string, input: unknown, output: unknown) =>
  process.stdout.write(JSON.stringify({ kind, input, output: output ?? null }) + '\n');

const LETTERS = ['a', 'B', 'z', 'İ', 'I', 'ı', 'ſ', 'K', 'Σ', 'σ', 'ς', 'ß', 'ẞ', 'é', 'É', 'ᾳ', 'ᾈ', 'Ǆ', 'ǅ', '中', '😀', '\ud83d', '\ude00', ' ', '\n', '\u2028', '\u00a0', '_', '-', '.', '1', '9', "'", '$', '\u0307', '𐐀', '𐐨', '{', '}', ']', '/', '\\', 't'];
const word = (max = 8) => some(max, () => pick(LETTERS)).join('');

const PATTERN = [
  'a', 'b', 'B', 'é', 'İ', 'ſ', 'k', '.', '\\d', '\\D', '\\w', '\\W', '\\s', '\\S', '\\b', '\\B', '^', '$', '|', '*', '+', '?', '*?', '+?', '??',
  '{2}', '{1,}', '{0,2}', '{2,1}', '{', '}', ']', '{,2}', '(', ')', '(?:', '(?=', '(?!', '(?<=', '(?<!', '(?<n>', '(?<é1>', '(?<1>', '(?i:', '(?-i:', '(?s:', '(?m:', '(?', '[ab]', '[^a]', '[a-k]', '[k-a]', '[\\d-x]',
  '[\\w]', '[^\\s]', '[]', '[^]', '[é-ſ]', '[α-ω]', '[', '\\', '\\x41', '\\x4', '\\u0041', '\\u4', '\\cA', '\\c', '\\0', '\\07', '\\8', '\\k', '\\-', '\\.', '\\/', '\\p{L}', '😀', '\\ud83d', '-', ',', '中', '[\\b]', '[\\cA\\c1]', '[a\\-z]', '\\t', '\\n',
  'ß', 'ẞ', 'ᾳ', 'ǆ', '1', ' ',
];
// Mostly balanced, so that most patterns compile.
const pattern = (depth: number): string =>
  some(4, () => {
    const roll = random();
    if (roll < 0.25 && depth > 0) {
      const open = pick(['(', '(', '(?:', '(?:', '(?=', '(?!', '(?<=', '(?<!', '(?<g>', '(?i:', '(?-i:', '(?s:']);
      return `${open}${pattern(depth - 1)})${pick(['', '', '', '?', '*', '+', '{0,2}', '{2}?'])}`;
    }
    if (roll < 0.33 && depth > 0) return `${pattern(0)}|${pattern(0)}`;
    return pick(PATTERN.filter((part) => !/^\(|^\)$|^\[$|^\\$/.test(part)));
  }).join('');

const subject = () => some(12, () => pick(['a', 'b', 'A', 'B', 'k', 'K', 'K', 's', 'ſ', 'é', 'É', '1', '8', ' ', '\n', '-', '😀', '\ud83d', '\ude00', '中', 'σ', 'ς', 'Σ', 'ß', 'ẞ', 'ᾳ', 'ᾼ', 'ǆ', 'ǅ', '\\', 'c', '\u0001', '\u0000', '\b', '\t', '{', '}', ',', '2', 'İ', '.'])).join('');

const DATES = [
  '2026-01-05', '2026-1-5', '2026/01/05', '2026-02-30', '2026-02-32', '2026-13-01', '2026-01-05T10:00:00Z', '2026-01-05T10:00:00.123Z', '2026-01-05T10:00:00.123456Z', '2026-01-05T10:00:00+08:00',
  '2026-01-05T10:00:00+08', '2026-01-05T10:00:00+0800', '2026-01-05 10:00:00', '2026-01-05 10:00:00+08', '2026-01-05 10:00:00.5+00', '2026-01-05 24:00:00', '2026-01-05T24:00:00Z', '2026-01-05T24:00:01Z', '2026-01-05T10', '2026-01-05T10:00',
  '20260105', '2026', '2026-01', '+002026-01-05', '-000001-01-01T00:00:00Z', '-000000-01-01T00:00:00Z', '0099-01-01', '1969-12-31T23:59:59.999Z', '1700-02-28', '1900-02-29', '2000-02-29', '', ' ', 'nope', '2026-01-05T10:00:00z', '2026-01-05t10:00:00Z',
  ' 2026-01-05T10:00:00Z', '2026-01-05T10:60:00Z', '2026-01-05T25:00:00Z', '2026-01-05T10:00:00.Z', '2026-01-05 10:00:00 +0800', '2026-01-05 10:00:00Z', '2026-01-05 10:00:00 UTC', '9999-12-31T23:59:59.999Z', '2026-00-10', '2026-01-00',
  '2023/05/08 (Mon) 02:41', '2023-05-08 (Mon)', '(x) 2023/5/8 2:41', '2023/05/08 (a (b)) 02:41', '2023/05/08(Mon)02:41', '2023-05-08T02:41:00Z (x)',
  '2026-01-05T10:00:00+23:59', '2026-01-05T10:00:00+24:00', '2026-01-05T10:00:00-25:00', '2026-01-05T10:00:00+2500', '2026-01-05T10:00:00+08:60', '2026-01-05T10:00:00+0860',
  '2026-01-05 10:00:00+25:00', '2026-01-05 10:00:00-24', '2026-01-05 10:00:00+08:60', '2026-01-05 10:00:00 +0860',
];
for (const text of DATES) {
  const at = new Date(text).getTime();
  emit('date', text, Number.isNaN(at) ? null : new Date(at).toISOString());
}

const JSON_PARTS = ['{', '}', '[', ']', ',', ':', '"a"', '"b":', '"c":1', '"', '"x', '\\', '\\n', '\\u00', '\\ud83d', '1', '-', '1.', '1e', 'tr', 'true', 'f', 'nul', 'null', 'NaN', 'Inf', '-Infinity', ' ', '\n', '\t', 'é', '😀', '\ud83d', "'"];
const partial = () => {
  if (random() < 0.4) return some(8, () => pick(JSON_PARTS)).join('');
  const whole = JSON.stringify(value(3), null, random() < 0.2 ? 2 : undefined);
  return whole.slice(0, int(whole.length + 1)) + (random() < 0.1 ? pick(JSON_PARTS) : '');
};
const value = (depth: number): unknown => {
  const roll = random();
  if (depth > 0 && roll < 0.3) return some(3, () => value(depth - 1));
  if (depth > 0 && roll < 0.75)
    return Object.fromEntries(some(5, () => [pick(['a', 'A', 'b', 'B', '_a', '-a', 'a-b', 'a_b', 'ab', 'aB', '10', '9', '2', 'é', 'e', 'E', 'z', 'Z', 'fileId', 'fileID', 'file_id', 'a.b', 'a b', '中', '文', '$ref', '']), value(depth - 1)]));
  return pick([null, true, false, 0, -1, 1.5, 1e21, 1e-7, '', 'x', 'é"\n', '\ud83d', '😀', '{{a}}']);
};

for (let i = 0; i < Number(count); i++) {
  const number = pick([random() * 10, random() * 1000, int(1e9) / 1000, int(20) / 2 + 0.25, int(200) / 20, -random() * 5, 1e21 * random()]);
  emit('fixed', number, [number.toFixed(1), number.toFixed(0), String(Math.round(number))]);
  const [text, other] = [word(), word(2)];
  emit('text', [text, other, i % 5, i % 9], [
    text.toLowerCase(), text.trim(), text.trimEnd(), text.replaceAll(/\s+/g, ' '), text.slice(i % 5), text.slice(-(i % 5)), text.slice(1, -1), text.padEnd(i % 9) + '|',
    text.replace(pick(['a', '{', '$']), other), text.replaceAll('a', `$&$1${other}$$`),
  ]);
  const input = partial();
  const parsed = safeParsePartialJSON(input);
  emit('partial', input, parsed === undefined ? null : JSON.stringify(parsed));
  const tree = value(4);
  emit('digest', tree, [await stableJsonDigest(tree), JSON.stringify(tree, null, 2)]);
  const [source, against] = [random() < 0.8 ? pattern(2) : some(6, () => pick(PATTERN)).join(''), subject()];
  let result: unknown;
  try {
    // The estimate of the load rules keeps the patterns that explode out.
    const estimate = testLoadRuleRegexp(source, against || 'a');
    const flags = random() < 0.5 ? 'i' : '';
    // The Go matcher only knows a back-reference that follows its group, and the load rules none.
    if (/(?<!\\)(?:\\\\)*\\[1-9]/.test(source)) throw new Error('unsupported');
    const matches = [...against.matchAll(new RegExp(source, `g${flags}`))].map((m) => [m.index, ...m.map((group) => group ?? '')]);
    result = { estimate, flags, matches };
  } catch {
    result = { estimate: testLoadRuleRegexp(source, against || 'a') };
  }
  emit('regexp', [source, against || 'a', against], result);
}
const REFERENCES: [string, string, string][] = [
  [String.raw`\bmodel (['"\x60])[^'"\x60\n]{1,120}\1 not found\b`, 'i', 'Model "a b" not found, model \'x\' not found, model `y\' not found'],
  [String.raw`(a+)b\1`, '', 'aabaa aab aabaaa'], [String.raw`(a+)b\1`, 'i', 'aAbAa'], [String.raw`(a)?\1b`, '', 'aab ab b'], [String.raw`(a\1)`, '', 'aa'],
  [String.raw`(?:(x)|(y))+\1\2`, '', 'xyy xyxx'], [String.raw`(\w)(?<=\1\1)c`, '', 'aac abc bbc'], [String.raw`(?<=\b\w(é))\1{2}`, 'i', 'aéÉé'],
  [String.raw`(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)\10`, '', 'abcdefghijj'], [String.raw`(.)(?!\1)`, '', 'aabbc'], [String.raw`(😀|a)\1`, '', '😀😀a'],
];
for (const [source, flags, against] of REFERENCES)
  emit('regexp', [source, against, against], { estimate: testLoadRuleRegexp(source, against), flags, matches: [...against.matchAll(new RegExp(source, `g${flags}`))].map((m) => [m.index, ...m.map((group) => group ?? '')]) });

// Go reads eight bytes at a time here, so each of these is put at every place among them.
const AROUND = ['"', '\\', '\n', '\b', '\u0000', '\u001f', ' ', '~', '\u007f', 'é', '中', '한', '\ud7ff', '\ue000', '\u2028', '😀', '\ud83d', '\ude00', '\ude00\ud83d', '"中\\😀\n'];
for (const special of AROUND) {
  const texts = Array.from({ length: 18 }, (_, at) => 'a'.repeat(at) + special + '/'.repeat(17 - at));
  emit('json', texts, JSON.stringify(texts));
}
