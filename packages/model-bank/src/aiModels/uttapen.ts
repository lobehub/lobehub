import type { AIChatModelCard } from '../types/aiModel';

// ref: https://api.uttapen.com/v1/models
const uttapenChatModels: AIChatModelCard[] = [
  {
    abilities: { functionCall: true, vision: true },
    contextWindowTokens: 1_000_000,
    description:
      'Uttapen Tuta is the strongest model in the Uttapen family, built for hard tasks and reviews.',
    displayName: 'Uttapen Tuta 1.1',
    enabled: true,
    id: 'uttapen/tuta',
    releasedAt: '2026-12-16',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, vision: true },
    contextWindowTokens: 1_000_000,
    description:
      'Uttapen Rivan is the default model in the Uttapen family, balanced for coding and general work.',
    displayName: 'Uttapen Rivan 1.1',
    enabled: true,
    id: 'uttapen/rivan',
    releasedAt: '2026-12-16',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, vision: true },
    contextWindowTokens: 1_000_000,
    description:
      'Uttapen Piko is the fast, affordable model in the Uttapen family for everyday tasks.',
    displayName: 'Uttapen Piko 1.0',
    enabled: true,
    id: 'uttapen/piko',
    releasedAt: '2026-12-11',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_050_000,
    displayName: 'GPT-6.3 Astra',
    id: 'openai/gpt-6.3-astra',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.4, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 8, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 40, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-12-11',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_050_000,
    displayName: 'GPT-6.2 Sol',
    enabled: true,
    id: 'openai/gpt-6.2-sol',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 10, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-17',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_050_000,
    displayName: 'GPT-6.1 Terra',
    id: 'openai/gpt-6.1-terra',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-26',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_050_000,
    displayName: 'GPT-6 Luna',
    id: 'openai/gpt-6-luna',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.01, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-22',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_000_000,
    displayName: 'Claude Fable 5.2',
    id: 'anthropic/claude-fable-5.2',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 8, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 40, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-09',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_000_000,
    displayName: 'Claude Opus 5.5',
    id: 'anthropic/claude-opus-5.5',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 4, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 20, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-22',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_000_000,
    displayName: 'Claude Sonnet 5.5',
    enabled: true,
    id: 'anthropic/claude-sonnet-5.5',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 10, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-28',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_000_000,
    displayName: 'Claude Haiku 5.5',
    id: 'anthropic/claude-haiku-5.5',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.01, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-07',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, video: true, vision: true },
    contextWindowTokens: 1_048_576,
    displayName: 'Gemini 4 Neon',
    id: 'google/gemini-4-neon',
    maxOutput: 943_718,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-18',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, video: true, vision: true },
    contextWindowTokens: 1_048_576,
    displayName: 'Gemini 4 Carbon',
    id: 'google/gemini-4-carbon',
    maxOutput: 943_718,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 4, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 20, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-10',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, video: true, vision: true },
    contextWindowTokens: 1_048_576,
    displayName: 'Gemini 4 Hydrogen',
    enabled: true,
    id: 'google/gemini-4-hydrogen',
    maxOutput: 943_718,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.075, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 7.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-12',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_048_576,
    displayName: 'DeepSeek V4.1 Flash',
    enabled: true,
    id: 'deepseek/deepseek-v4.1-flash',
    maxOutput: 943_718,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.018, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.48, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-10',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 500_000,
    displayName: 'Grok 4.7',
    id: 'x-ai/grok-4.7',
    maxOutput: 450_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 6, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-21',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, video: true, vision: true },
    contextWindowTokens: 1_000_000,
    displayName: 'Qwen4 Max',
    id: 'qwen/qwen4-max',
    maxOutput: 131_072,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0712, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.425, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.275, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-16',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, vision: true },
    contextWindowTokens: 524_288,
    displayName: 'Llama 4 Maverick',
    id: 'meta-llama/llama-4-maverick',
    maxOutput: 32_768,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.17, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.35, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2025-04-05',
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_048_576,
    displayName: 'Mistral Large 4',
    id: 'mistralai/mistral-large-4-0',
    maxOutput: 262_144,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.07, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.7, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-06',
    type: 'chat',
  },
];

export const allModels = [...uttapenChatModels];

export default allModels;
