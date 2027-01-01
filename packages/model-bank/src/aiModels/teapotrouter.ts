import type { AIChatModelCard, PricingUnit, PricingUnitName } from '../types/aiModel';

/**
 * Models Teapot Router serves, priced as a standard account is billed, in USD per
 * million tokens.
 *
 * ref (prices, read on 2027-01-02): https://teapotrouter.com/api/pricing, the
 * machine-readable table behind https://teapotrouter.com/pricing
 * - Cached input reads bill at a fraction of the input price.
 * - Claude models list no cache write price, so none is declared here.
 * - GPT models have a long-context tier. Once a request passes 272,000 input
 *   tokens, the higher rate applies to all of that request's input, cached input,
 *   cache writes and output. The cache write price is the 30-minute lifetime rate.
 *
 * Abilities and limits are declared only where Teapot Router publishes them, so
 * the cards carry no context window, output limit or tool-calling flag, and
 * vision and file input only for the one model that lists them.
 */

/** Input, cached input read and output prices, the same at every context length. */
const claudePricing = (input: number, cachedInput: number, output: number): PricingUnit[] => [
  { name: 'textInput', rate: input, strategy: 'fixed', unit: 'millionTokens' },
  { name: 'textInput_cacheRead', rate: cachedInput, strategy: 'fixed', unit: 'millionTokens' },
  { name: 'textOutput', rate: output, strategy: 'fixed', unit: 'millionTokens' },
];

/**
 * GPT prices in the standard tier and in the long-context tier, each listed as
 * input, cached input read, cache write and output.
 */
const gptPricing = (standard: number[], longContext: number[]): PricingUnit[] =>
  (['textInput', 'textInput_cacheRead', 'textInput_cacheWrite', 'textOutput'] as const).map(
    (name, index) => ({
      name: name as PricingUnitName,
      strategy: 'tiered',
      tiers: [
        { rate: standard[index], upTo: 272_000 },
        { rate: longContext[index], upTo: 'infinity' },
      ],
      unit: 'millionTokens',
    }),
  );

const teapotrouterChatModels: AIChatModelCard[] = [
  {
    displayName: 'Claude Fable 5.2',
    enabled: true,
    family: 'claude-mythos',
    generation: 'mythos-5.2',
    id: 'claude-fable-5-2',
    pricing: { units: claudePricing(2.72, 0.068, 13.6) },
    type: 'chat',
  },
  {
    displayName: 'Claude Fable 5',
    enabled: true,
    family: 'claude-mythos',
    generation: 'mythos-5',
    id: 'claude-fable-5',
    pricing: { units: claudePricing(3.4, 0.34, 17) },
    type: 'chat',
  },
  {
    displayName: 'Claude Opus 5.5',
    enabled: true,
    family: 'claude-opus',
    generation: 'claude-5.5',
    id: 'claude-opus-5-5',
    pricing: { units: claudePricing(1.36, 0.068, 6.8) },
    type: 'chat',
  },
  {
    displayName: 'Claude Opus 5',
    enabled: true,
    family: 'claude-opus',
    generation: 'claude-5',
    id: 'claude-opus-5',
    pricing: { units: claudePricing(1.7, 0.17, 8.5) },
    type: 'chat',
  },
  {
    displayName: 'Claude Sonnet 5.5',
    enabled: true,
    family: 'claude-sonnet',
    generation: 'claude-5.5',
    id: 'claude-sonnet-5-5',
    pricing: { units: claudePricing(0.68, 0.034, 3.4) },
    type: 'chat',
  },
  {
    displayName: 'Claude Sonnet 5',
    enabled: true,
    family: 'claude-sonnet',
    generation: 'claude-5',
    id: 'claude-sonnet-5',
    pricing: { units: claudePricing(0.68, 0.068, 3.4) },
    type: 'chat',
  },
  {
    displayName: 'Claude Haiku 4.5',
    enabled: true,
    family: 'claude-haiku',
    generation: 'claude-4.5',
    id: 'claude-haiku-4-5',
    pricing: { units: claudePricing(0.34, 0.034, 1.7) },
    type: 'chat',
  },
  {
    abilities: {
      files: true,
      reasoning: true,
      vision: true,
    },
    description:
      "OpenAI's flagship reasoning model for complex coding, visual design, research and professional work.",
    displayName: 'GPT-6.3 Astra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.3',
    id: 'gpt-6.3-astra',
    pricing: {
      units: gptPricing([0.52, 0.026, 0.65, 2.6], [1.04, 0.052, 1.3, 3.9]),
    },
    settings: { reasoningEffort: { levels: ['low', 'medium', 'high', 'xhigh'] } },
    type: 'chat',
  },
  {
    abilities: { reasoning: true },
    displayName: 'GPT-6.2 Sol',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.2',
    id: 'gpt-6.2-sol',
    pricing: {
      units: gptPricing([0.13, 0.0065, 0.1625, 0.65], [0.26, 0.013, 0.325, 0.975]),
    },
    settings: { reasoningEffort: { levels: ['low', 'medium', 'high', 'xhigh'] } },
    type: 'chat',
  },
  {
    abilities: { reasoning: true },
    displayName: 'GPT-6.2 Astra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.2',
    id: 'gpt-6.2-astra',
    pricing: {
      units: gptPricing([0.52, 0.026, 0.65, 2.6], [1.04, 0.052, 1.3, 3.9]),
    },
    settings: { reasoningEffort: { levels: ['low', 'medium', 'high', 'xhigh'] } },
    type: 'chat',
  },
  {
    abilities: { reasoning: true },
    displayName: 'GPT-6.1 Sol',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.1',
    id: 'gpt-6.1-sol',
    pricing: {
      units: gptPricing([0.13, 0.0065, 0.1625, 0.65], [0.26, 0.013, 0.325, 0.975]),
    },
    settings: { reasoningEffort: { levels: ['low', 'medium', 'high', 'xhigh'] } },
    type: 'chat',
  },
  {
    abilities: { reasoning: true },
    displayName: 'GPT-6.1 Terra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.1',
    id: 'gpt-6.1-terra',
    pricing: {
      units: gptPricing([0.065, 0.00325, 0.08125, 0.325], [0.13, 0.0065, 0.1625, 0.4875]),
    },
    settings: { reasoningEffort: { levels: ['none', 'low', 'medium', 'high', 'xhigh'] } },
    type: 'chat',
  },
  {
    abilities: { reasoning: true },
    displayName: 'GPT-6 Astra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6',
    id: 'gpt-6-astra',
    pricing: {
      units: gptPricing([0.65, 0.065, 0.8125, 3.25], [1.3, 0.13, 1.625, 4.875]),
    },
    settings: { reasoningEffort: { levels: ['low', 'medium', 'high', 'xhigh'] } },
    type: 'chat',
  },
];

export const allModels = [...teapotrouterChatModels];

export default allModels;
