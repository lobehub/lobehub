import type { AIChatModelCard } from '../types/aiModel';

// https://uncensoredlabs.dev/v1/models (verified 2026-12-03 UTC)
const uncensoredLabsChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Abliterated DeepSeek V4.1 Flash 1017 with 1M context, vision input, reasoning, and tool calling.',
    displayName: 'DeepSeek V4.1 Flash 1017 Abliterated',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4.1-flash-1017-abliterated',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.019, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.45, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-17',
    settings: {
      reasoningEffort: {
        controlsThinking: true,
        default: 'high',
        levels: ['none', 'low', 'high', 'max'],
      },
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
    contextWindowTokens: 1_048_576,
    description:
      'Fast abliterated DeepSeek V4.1 Flash 1017 with 1M context, vision input, reasoning, and tool calling.',
    displayName: 'DeepSeek V4.1 Flash 1017 Fast Abliterated',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4.1-flash-abliterated-fast',
    maxOutput: 65_536,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.025, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.45, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-17',
    settings: {
      reasoningEffort: {
        controlsThinking: true,
        default: 'high',
        levels: ['none', 'low', 'high', 'max'],
      },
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
    contextWindowTokens: 1_048_576,
    description:
      'Standard DeepSeek V4.1 Flash 1017 with 1M context, vision input, reasoning, and tool calling.',
    displayName: 'DeepSeek V4.1 Flash 1017',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4.1-flash-fast',
    maxOutput: 262_144,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.002, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.01, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.08, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-17',
    settings: {
      reasoningEffort: {
        controlsThinking: true,
        default: 'high',
        levels: ['none', 'low', 'high', 'max'],
      },
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Abliterated GLM-5.3 flagship reasoning and coding model with 1M context and tool calling.',
    displayName: 'GLM-5.3 Abliterated',
    enabled: true,
    family: 'glm',
    generation: 'glm-5',
    id: 'glm-5.3-abliterated',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-08-14',
    settings: {
      reasoningEffort: {
        default: 'high',
        levels: ['low', 'high', 'max'],
      },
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
    contextWindowTokens: 1_048_576,
    description:
      'Abliterated GLM-5.3 Flash multimodal reasoning and coding model with 1M context, vision input, and tool calling.',
    displayName: 'GLM-5.3 Flash Abliterated',
    enabled: true,
    family: 'glm',
    generation: 'glm-5',
    id: 'glm-5.3-flash-abliterated',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.025, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-08-26',
    settings: {
      reasoningEffort: {
        default: 'high',
        levels: ['low', 'high', 'max'],
      },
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
    contextWindowTokens: 1_048_576,
    description:
      'Abliterated Kimi K3.1 Pro with 1M context, vision input, reasoning, and tool calling.',
    displayName: 'Kimi K3.1 Pro Abliterated',
    enabled: true,
    family: 'kimi',
    generation: 'kimi-k3',
    id: 'kimi-k3.1-pro-abliterated',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-23',
    settings: {
      reasoningEffort: {
        default: 'high',
        levels: ['low', 'high', 'max'],
      },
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
    contextWindowTokens: 1_048_576,
    description:
      'Standard Kimi K3.1 Pro with 1M context, vision input, reasoning, and tool calling.',
    displayName: 'Kimi K3.1 Pro',
    enabled: true,
    family: 'kimi',
    generation: 'kimi-k3',
    id: 'kimi-k3.1-pro',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.25, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-23',
    settings: {
      reasoningEffort: {
        default: 'high',
        levels: ['low', 'high', 'max'],
      },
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
    contextWindowTokens: 1_048_576,
    description:
      'MiniMax M3.1 Flash multimodal coding and reasoning model with 1M context and 512K output.',
    displayName: 'MiniMax M3.1 Flash',
    enabled: true,
    family: 'minimax',
    generation: 'minimax-m3',
    id: 'minimax-m3.1-flash',
    maxOutput: 512_000,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.002, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.02, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.08, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-19',
    settings: {
      reasoningEffort: {
        default: 'high',
        levels: ['low', 'high', 'max'],
      },
    },
    type: 'chat',
  },
];

export const allModels = [...uncensoredLabsChatModels];

export default allModels;
