/**
 * Records what LobeHub charges for generated token counts: every model with a
 * price of its own shape, and prices made up to reach the rest.
 *
 *   tsx scripts/record-costs.mts <seed> <cases per price> > costs.jsonl
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '../..');
const [seed, count] = process.argv.slice(2);
const load = (file: string) => import(pathToFileURL(path.resolve(root, file)).href);
const { computeChatCost } = await load('packages/model-runtime/src/core/usageConverters/utils/computeChatCost.ts');
const { getModelPricing } = await load('packages/model-runtime/src/utils/getModelPricing.ts');
const { resolveImplicitCacheTTLSeconds } = await load('packages/model-runtime/src/utils/implicitCacheTTL.ts');
const { loadModels } = await load('packages/model-bank/src/aiModels/index.ts');
console.log = console.warn = console.error = console.info = console.debug = () => {};

let state = Number(seed) >>> 0;
const random = () => {
  state = (state + 0x6d_2b_79_f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const chance = (p: number) => random() < p;
const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)];
const tokens = () => pick([0, 1, 999, 32_000, 128_000, 200_000, 200_001, 256_000, 1_000_000, Math.floor(random() * 2_000_000)]);

const KEYS: [string, number][] = [
  ['inputAudioTokens', 0.2], ['inputCacheMissTokens', 0.6], ['inputCachedAudioTokens', 0.08], ['inputCachedImageTokens', 0.08], ['inputCachedTextTokens', 0.08],
  ['inputCachedTokens', 0.5], ['inputCachedVideoTokens', 0.05], ['inputCharacters', 0.05], ['inputImageTokens', 0.2], ['inputTextTokens', 0.6], ['inputToolTokens', 0.15],
  ['inputVideoTokens', 0.15], ['inputWriteCacheTokens', 0.4], ['inputWriteCacheTokens1h', 0.25], ['outputAudioTokens', 0.1], ['outputImageTokens', 0.15], ['outputReasoningTokens', 0.4], ['outputTextTokens', 0.6],
  ['outputVideoTokens', 0.1], ['totalInputTokens', 0.8], ['totalOutputTokens', 0.8],
];
const usage = () => Object.fromEntries(KEYS.filter(([, p]) => chance(p)).map(([key]) => [key, tokens()]));

const NAMES = [
  'textInput', 'textInput_cacheRead', 'textInput_cacheWrite', 'textOutput', 'imageInput', 'imageInput_cacheRead', 'imageOutput', 'imageGeneration',
  'videoInput', 'videoGeneration', 'audioInput', 'audioInput_cacheRead', 'audioOutput',
];
const unit = (name: string): any =>
  pick<() => any>([
    () => ({ name, rate: pick([0, 0.017, 0.075, 0.2777777777777778, 1.25, 10]), strategy: 'fixed', unit: chance(0.9) ? 'millionTokens' : pick(['millionCharacters', 'image']) }),
    () => ({ name, strategy: 'tiered', tiers: pick([[], [{ rate: 1, upTo: 200_000 }, { rate: 2.5, upTo: 'infinity' }], [{ rate: 1, upTo: 1000 }, { rate: 3, upTo: 32_000 }]]), unit: 'millionTokens' }),
    () => ({
      name, strategy: 'lookup', unit: 'millionTokens',
      lookup: pick([
        { prices: { '1h': 6, '5m': 3.75 }, pricingParams: ['ttl'] }, { prices: { '1h': 6 }, pricingParams: ['ttl'] }, { prices: { false: 1, true: 4 }, pricingParams: ['thinkingMode'] },
        { prices: { '[0, 0.032]_[0, 0.0002]': 1, '[0, 0.032]_[0.0002, infinity]': 2, '[0.032, infinity]': 3 }, pricingParams: ['textInputRange', 'textOutputRange'] },
        { prices: { '[0, 0.128]': 2, '[0.128, infinity]': 4 }, pricingParams: ['textInputRange'] }, { prices: { '[true]': 9 }, pricingParams: ['thinkingMode'] },
        { prices: { a: 1 }, pricingParams: [] }, { prices: { a: 1 }, pricingParams: ['unknown'] },
      ]),
    }),
  ])();

const emit = (kind: string, input: any, run: () => unknown) => {
  let output: unknown;
  try {
    output = run() ?? null;
  } catch (error) {
    output = { error: (error as Error).message };
  }
  process.stdout.write(JSON.stringify({ kind, input, output }) + '\n');
};
const charge = (pricing: any, given: any, ttl?: string) =>
  computeChatCost(pricing, given, ttl ? { lookupParams: { ttl } } : undefined)?.totalCost;

const shapes = new Set<string>();
for (const { id, pricing, providerId } of await loadModels()) {
  if (!pricing) continue;
  const shape = JSON.stringify([pricing.currency, pricing.units.map((u: any) => [u.name, u.strategy, u.unit, u.lookup?.pricingParams, u.tiers?.length])]);
  if (shapes.has(shape) && !process.env.EVERY_MODEL) continue;
  shapes.add(shape);
  for (let i = 0; i < Number(count); i++) {
    const given = usage();
    const ttl = pick([undefined, '5m', '1h']);
    const card = await getModelPricing(id, providerId);
    emit('cost', { model: id, provider: providerId, ttl, usage: given }, () => charge(card, given, ttl));
  }
}
// Writes that last an hour cost 8/5 of the others. A weight rounded before it is multiplied adds a credit.
const written = (total: number, hour: number) => ({ inputWriteCacheTokens: total, inputWriteCacheTokens1h: hour, totalInputTokens: total });
const writes = (price: any) => ({ units: [{ name: 'textInput_cacheWrite', unit: 'millionTokens', ...price }] });
for (const [price, total, hour] of [
  [{ rate: 6.25, strategy: 'fixed' }, 104_098, 100_002],
  [{ lookup: { prices: { '5m': 5 }, pricingParams: ['ttl'] }, strategy: 'lookup' }, 4613, 4613],
  [{ strategy: 'tiered', tiers: [{ rate: 0.125, upTo: 100_000 }, { rate: 0.625, upTo: 'infinity' }] }, 100_003, 100_003],
  [{ strategy: 'tiered', tiers: [{ rate: 0.125, upTo: 100_000 }, { rate: 0.625, upTo: 'infinity' }] }, 100_000, 99_992],
] as const)
  emit('cost', { pricing: writes(price), usage: written(total, hour) }, () => charge(writes(price), written(total, hour)));
// The charge is rounded once, from the exact decimal product and quotient.
const lookup = (prices: any, param: string) => ({ lookup: { prices, pricingParams: [param] }, strategy: 'lookup' });
for (const [currency, name, price, given] of [
  ['CNY', 'textInput_cacheWrite', { rate: 0.017, strategy: 'fixed' }, written(49_840, 0)],
  ['CNY', 'textInput_cacheWrite', lookup({ '1h': 0.16, '5m': 0.1 }, 'ttl'), written(214, 1)],
  ['USD', 'textInput_cacheWrite', { rate: 0.2777777777777778, strategy: 'fixed' }, written(3, 1)],
  ['USD', 'textInput_cacheWrite', { rate: 1, strategy: 'fixed' }, written(3_000_000_000_000_000, 2)],
  ['USD', 'textInput_cacheWrite', { rate: 1, strategy: 'fixed' }, written(10.5, 0.7)],
  ['USD', 'textInput', { rate: 0.017, strategy: 'fixed' }, { totalInputTokens: 3000 }],
  ['USD', 'textOutput', { strategy: 'tiered', tiers: [{ rate: 0.017, upTo: 'infinity' }] }, { outputTextTokens: 3000 }],
  ['CNY', 'textOutput', { rate: 3.333_333_333_333_333_4e-8, strategy: 'fixed' }, { outputTextTokens: 3 }],
  ['CNY', 'textInput', lookup({ '[false]': 0.1 }, 'thinkingMode'), { totalInputTokens: 213 }],
] as const) {
  const pricing = { currency, units: [{ name, unit: 'millionTokens', ...price }] };
  emit('cost', { pricing, usage: given }, () => charge(pricing, given));
}
const lifetimes = ['openai/GPT-5', 'openai/x', 'o3', 'o', 'chatgpt-4o', 'my-gpt-4', 'a/b/glm-5', 'Kimi-k2', 'moonshot-v1', 'gemini-3-pro', 'google/gemini', 'claude-opus-5', 'deepseek-v4', ''];
for (const id of lifetimes) emit('cacheTTL', id, () => resolveImplicitCacheTTLSeconds(id));
for (let i = 0; i < Number(count) * 100; i++) {
  const pricing = { currency: pick([undefined, 'USD', 'CNY']), units: NAMES.filter(() => chance(0.4)).map(unit) };
  const given = usage();
  const ttl = pick([undefined, '5m', '1h']);
  emit('cost', { pricing, ttl, usage: given }, () => charge(pricing, given, ttl));
}
// What a deployment says a call costs may be less than the list price, which then stands beside it.
const reduced = (price: number, by: number) => Number((price * by).toFixed(12));
const reduce = (u: any, by: number): any => {
  if (u.strategy === 'fixed') return { ...u, originalRate: u.rate, rate: reduced(u.rate, by) };
  if (u.strategy === 'tiered')
    return { ...u, tiers: u.tiers.map((tier: any) => ({ ...tier, originalRate: tier.rate, rate: reduced(tier.rate, by) })) };
  const { prices } = u.lookup;
  const lower = Object.fromEntries(Object.entries<number>(prices).map(([key, price]) => [key, reduced(price, by)]));
  return { ...u, lookup: { ...u.lookup, originalPrices: prices, prices: lower } };
};
const read = { inputCacheMissTokens: 604, inputCachedTokens: 397, inputWriteCacheTokens: 203, inputWriteCacheTokens1h: 101, outputReasoningTokens: 34, outputTextTokens: 200, totalInputTokens: 1204, totalOutputTokens: 234 };
const cards: any[][] = [
  [['textInput', 3], ['textInput_cacheRead', 0.3], ['textInput_cacheWrite', 3.75], ['textOutput', 15]].map(([name, rate]) => ({ name, rate, strategy: 'fixed', unit: 'millionTokens' })),
  [['textInput', 1.25], ['textInput_cacheRead', 0.125], ['textOutput', 10]].map(([name, rate]: any) => ({ name, strategy: 'tiered', tiers: [{ rate, upTo: 200_000 }, { rate: rate * 2, upTo: 'infinity' }], unit: 'millionTokens' })),
  [
    { name: 'textInput', rate: 5, strategy: 'fixed', unit: 'millionTokens' }, { name: 'textInput_cacheRead', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
    { lookup: { prices: { '1h': 10, '5m': 6.25 }, pricingParams: ['ttl'] }, name: 'textInput_cacheWrite', strategy: 'lookup', unit: 'millionTokens' },
    { lookup: { prices: { '[0, 0.2]': 25, '[0.2, infinity]': 37.5 }, pricingParams: ['textInputRange'] }, name: 'textOutput', strategy: 'lookup', unit: 'millionTokens' },
  ],
];
for (const units of cards)
  for (const currency of ['USD', 'CNY'])
    for (const by of [1, 0.9, 0.73, 1 / 3]) {
      const pricing = { currency, units: by === 1 ? units : units.map((u) => reduce(u, by)) };
      const long = { ...read, inputCacheMissTokens: 200_604, totalInputTokens: 201_204 };
      for (const given of [read, long])
        for (const ttl of ['5m', '1h']) emit('cost', { pricing, ttl, usage: given }, () => charge(pricing, given, ttl));
    }
