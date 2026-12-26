import type { AIChatModelCard, AIEmbeddingModelCard } from '../types/aiModel';

// Models, limits and prices (USD per 1M tokens):
// https://docs.openrelay.inc/docs/inference/models
// https://docs.openrelay.inc/docs/inference/pricing
// Prompt caching is automatic; cached prompt tokens bill at the cache-read rate.
const openrelayChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 262_144,
    description:
      'Kimi K3.1 Pro from Moonshot AI, served by OpenRelay. Text and image input, tool calling and JSON schema output. Reasoning is on by default; reasoning_effort none turns it off.',
    displayName: 'Kimi K3.1 Pro',
    enabled: true,
    family: 'kimi',
    generation: 'kimi-k3.1',
    id: 'openrelay/kimi-k3.1-pro',
    maxOutput: 262_144,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.24, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 7, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    settings: {
      // The endpoint returns 400 for these two parameters on this model.
      disabledParams: ['frequency_penalty', 'presence_penalty'],
      reasoningEffort: { levels: ['none', 'low', 'high', 'max'] },
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 393_216,
    description:
      'DeepSeek V4.1 Flash, served by OpenRelay. Text and image input (JPEG, PNG, GIF, WebP), tool calling and JSON schema output. Reasoning is on by default; reasoning_effort none turns it off.',
    displayName: 'DeepSeek V4.1 Flash',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4.1',
    id: 'openrelay/deepseek-v4.1-flash',
    maxOutput: 384_000,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.01, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheWrite', rate: 0.035, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.035, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.33, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    settings: {
      reasoningEffort: { levels: ['none', 'low', 'high', 'max'] },
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 262_144,
    description:
      'GLM-5.3-Flash from Z.ai, served by OpenRelay. Text and image input, tool calling and JSON schema output. Reasoning is always on.',
    displayName: 'GLM-5.3-Flash',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.3',
    id: 'openrelay/glm-5.3-flash',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.009, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.045, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.18, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
    },
    contextWindowTokens: 256_000,
    description:
      'Gemma 4 31B (instruction tuned) from Google, served by OpenRelay. Text input only, tool calling and JSON schema output. Reasoning is off by default and on for any reasoning_effort other than none.',
    displayName: 'Gemma 4 31B',
    enabled: true,
    family: 'gemma',
    generation: 'gemma-4',
    id: 'openrelay/gemma-4-31b',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.007, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.07, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    settings: {
      // Reasoning is on or off, not graded: every level above none behaves the same.
      reasoningEffort: { default: 'none', levels: ['none', 'high'] },
    },
    type: 'chat',
  },
];

export const openrelayEmbeddingModels: AIEmbeddingModelCard[] = [
  {
    contextWindowTokens: 8192,
    description:
      'BAAI bge-m3 text embeddings, served by OpenRelay. Returns 1,024-dimension vectors.',
    displayName: 'BGE-M3',
    id: 'openrelay/bge-m3',
    maxDimension: 1024,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.013, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
];

export const allModels = [...openrelayChatModels, ...openrelayEmbeddingModels];

export default allModels;
