import type { AIChatModelCard } from '../types/aiModel';

// ref: https://nodehelix.io/pricing (USD equivalent rates per 1M tokens)
const nodehelixChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_024_000,
    description:
      'DeepSeek V4.1 Flash is a fast multimodal chat model with a 1M context window, vision input, structured JSON output, and tool calling.',
    displayName: 'DeepSeek V4.1 Flash',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4.1-flash',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.0042, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.21, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.84, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_024_000,
    description:
      'DeepSeek V4.1 Flash Economy is a lower-cost tier of DeepSeek V4.1 Flash with a 1M context window, vision input, structured JSON output, and tool calling.',
    displayName: 'DeepSeek V4.1 Flash Economy',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4.1-flash-economy',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.00336, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.168, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.672, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_024_000,
    description:
      'DeepSeek V4 Pro is a reasoning-capable model with a 1M context window and tool calling for complex analysis and agentic workflows.',
    displayName: 'DeepSeek V4 Pro',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4-pro',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.0264, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.792, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.376, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'DeepSeek V4 Flash is a text model with a 1M context window, structured JSON output, and tool calling.',
    displayName: 'DeepSeek V4 Flash',
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4-flash',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.0168, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.528, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.584, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 1_024_000,
    description:
      'GLM 5.4 is Zhipu GLM flagship model with a 1M context window, reasoning, vision input, and tool calling for coding and agentic tasks.',
    displayName: 'GLM 5.4',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.4',
    id: 'glm-5.4',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.234, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.26, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.96, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 1_024_000,
    description:
      'GLM 5.3 Flash is a fast, low-cost multimodal GLM model with a 1M context window, vision input, and tool calling.',
    displayName: 'GLM 5.3 Flash',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.3',
    id: 'glm-5.3-flash',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.03, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_024_000,
    description:
      'GLM 5.2 is a reasoning model with a 1M context window, prompt caching, and tool calling.',
    displayName: 'GLM 5.2',
    family: 'glm',
    generation: 'glm-5.2',
    id: 'glm-5.2',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.156, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.84, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.64, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 256_000,
    description:
      'Seed 2.1 Turbo is a multimodal chat model with a 256K context window, vision input, and tool calling.',
    displayName: 'Seed 2.1 Turbo',
    enabled: true,
    id: 'seed-2.1-turbo',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.09, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.45, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.25, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 256_000,
    description:
      'Seed 2.0 Pro is a general-purpose multimodal model with a 256K context window, vision input, and tool calling.',
    displayName: 'Seed 2.0 Pro',
    enabled: true,
    id: 'seed-2.0-pro',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.09, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.45, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.7, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      vision: true,
    },
    contextWindowTokens: 256_000,
    description:
      'Seed 2.0 Lite is a lightweight multimodal model with a 256K context window and vision input.',
    displayName: 'Seed 2.0 Lite',
    id: 'seed-2.0-lite',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.045, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.225, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.8, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      vision: true,
    },
    contextWindowTokens: 256_000,
    description:
      'Seed 2.0 Mini is a fast, compact multimodal model with a 256K context window and vision input.',
    displayName: 'Seed 2.0 Mini',
    id: 'seed-2.0-mini',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.018, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.09, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.36, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 262_144,
    description:
      'Seed 2.0 Code is a coding-focused multimodal model with a 256K context window, vision input, prompt caching, and tool calling.',
    displayName: 'Seed 2.0 Code',
    enabled: true,
    id: 'seed-2.0-code',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.6, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.6, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
];

export const allModels = [...nodehelixChatModels];

export default allModels;
