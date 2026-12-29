/**
 * Shared by the recorders of pkg/agentruntime: loads modules of LobeHub,
 * freezes the clock, and writes one JSON line per case, gzipped.
 */
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { gzipSync } = require('node:zlib');

const root = path.resolve(__dirname, '../../../..');
const [seed, count] = process.argv.slice(2);
const rounds = Number(count);
let NOW = Date.parse('2026-03-04T05:06:07.089Z');
/** Lets time pass, or go back when negative. */
const pass = (milliseconds: number) => void (NOW += milliseconds);

const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args: any[]) {
    super(...((args.length > 0 ? args : [NOW]) as [number]));
  }
  static now() {
    return NOW;
  }
} as any;
// Loading the server modules logs; the vectors own the standard output.
for (const level of ['log', 'info', 'warn', 'debug'] as const) console[level] = () => {};

(Module as any)._extensions['.md'] = (module: any, file: string) => {
  module.exports = { __esModule: true, default: fs.readFileSync(file, 'utf8') };
};
Module.registerHooks({
  resolve: (specifier: string, context: any, next: any) => {
    try {
      return next(specifier, context);
    } catch (error: any) {
      if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
      return next(specifier, { ...context, conditions: ['node', 'import', 'default'] });
    }
  },
});

// Functions a module keeps to itself are reached by adding an export to its
// source as it is read, so the recorded function is always the one that ships.
const internals = new Map<string, string[]>();
fs.readFileSync = ((read) => (file: any, ...rest: any[]) => {
  const text = read(file, ...rest);
  const names = internals.get(file);
  return names ? `${text}\nexport const internals = { ${names.join(', ')} };\n` : text;
})(fs.readFileSync);

const load = (file: string) => require(path.resolve(root, file));
const loadInternals = (file: string, names: string[]) => {
  internals.set(path.resolve(root, file), names);
  const { internals: found } = load(file);
  if (!found) throw new Error(`${file} was loaded before its internals were asked for`);
  return found;
};

let state = Number(seed) >>> 0;
const random = () => {
  state = (state + 0x6d_2b_79_f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const int = (max: number) => Math.floor(random() * max);
const pick = <T,>(items: readonly T[]): T => items[int(items.length)];
const some = <T,>(max: number, make: () => T): T[] => Array.from({ length: int(max + 1) }, make);
const chance = (p: number) => random() < p;
/** An object with each property present or not. */
const maybe = (fields: Record<string, () => unknown>, p = 0.6) =>
  Object.fromEntries(Object.entries(fields).flatMap(([key, make]) => (chance(p) ? [[key, make()]] : [])));

// One kind after another, which packs far better than the order of recording.
const lines: Record<string, Buffer[]> = {};
process.on('exit', () => {
  const all = Object.values(lines).flat();
  if (all.length > 0) fs.writeFileSync(1, gzipSync(Buffer.concat(all), { level: 9 }));
});

const seen = new Set<string>();
/** Runs a legacy function on the JSON form of the input, as Go will read it. */
const record = async (kind: string, input: unknown, run: (input: any) => unknown) => {
  const text = JSON.stringify(input);
  if (seen.has(kind + text)) return;
  seen.add(kind + text);
  let result: Record<string, unknown>;
  try {
    result = { output: await run(JSON.parse(text)) };
  } catch (error: any) {
    // The runtime's own errors carry a text; the engine's differ from Go's.
    result = { throws: error?.constructor === Error ? error.message : true };
  }
  (lines[kind] ??= []).push(Buffer.from(JSON.stringify({ kind, input: JSON.parse(text), ...result }) + '\n'));
};

/** What JSON can hold in the place of a missing value. */
const FALSY = ['', 0, false];

module.exports = { FALSY, NOW, chance, int, load, loadInternals, maybe, pass, pick, random, record, rounds, some };
