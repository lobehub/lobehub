import type { AIChatModelCard } from '../types/aiModel';

const sinogateChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'DeepSeek V4.1 Flash multimodal fast reasoning model with 1M context, thinking mode, vision, and tool calling.',
    displayName: 'DeepSeek-V4.1-Flash',
    enabled: true,
    id: 'deepseek-v4-1-flash-261017',
    maxOutput: 384_000,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.18, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.0036, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.72, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_000_000,
    description:
      'DeepSeek V4 Pro flagship reasoning model with 1M context window, deep thinking controls, and structured outputs.',
    displayName: 'DeepSeek-V4-Pro',
    enabled: true,
    id: 'deepseek-v4-pro-ga-260813',
    maxOutput: 384_000,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.79, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.03, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.38, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_000_000,
    description:
      'DeepSeek V4 Flash general-availability reasoning model with 1M context and low-latency streaming.',
    displayName: 'DeepSeek-V4-Flash',
    id: 'deepseek-v4-flash-ga-260731',
    maxOutput: 384_000,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.26, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.01, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.79, strategy: 'fixed', unit: 'millionTokens' },
      ],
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
    contextWindowTokens: 1_000_000,
    description:
      'Qwen4-Max flagship multimodal model combining coding, reasoning, vision understanding, and tool calling.',
    displayName: 'Qwen4-Max',
    enabled: true,
    id: 'qwen4-max',
    maxOutput: 131_072,
    pricing: {
      units: [
        { name: 'textInput', rate: 1.38, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.07, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.14, strategy: 'fixed', unit: 'millionTokens' },
      ],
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
      'Qwen3.8-Max multimodal reasoning model for complex coding, analysis, and agentic workflows.',
    displayName: 'Qwen3.8-Max',
    id: 'qwen3.8-max',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput', rate: 1.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 5.24, strategy: 'fixed', unit: 'millionTokens' },
      ],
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
    contextWindowTokens: 1_000_000,
    description:
      'Qwen3.6-Flash high-throughput multimodal model with 1M context and cost-effective reasoning.',
    displayName: 'Qwen3.6-Flash',
    id: 'qwen3.6-flash',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.02, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.89, strategy: 'fixed', unit: 'millionTokens' },
      ],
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
    contextWindowTokens: 200_000,
    description:
      'Zhipu GLM-5.4 flagship reasoning and coding model with vision support and tool calling.',
    displayName: 'GLM-5.4',
    enabled: true,
    id: 'glm-5.4',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput', rate: 1.06, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.26, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.71, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_048_576,
    description:
      'Zhipu GLM-5.3 long-context coding and agentic model with 1M context and 128K output.',
    displayName: 'GLM-5.3',
    id: 'glm-5.3',
    maxOutput: 131_072,
    pricing: {
      units: [
        { name: 'textInput', rate: 1.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.27, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.65, strategy: 'fixed', unit: 'millionTokens' },
      ],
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
      'Moonshot Kimi K3.1 Pro multimodal reasoning model for deep research, coding, and long-horizon tasks.',
    displayName: 'Kimi-K3.1-Pro',
    enabled: true,
    id: 'kimi-k3.1-pro',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput', rate: 1.99, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 10.41, strategy: 'fixed', unit: 'millionTokens' },
      ],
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
      'Moonshot Kimi K3 multimodal reasoning model with graded reasoning effort and structured outputs.',
    displayName: 'Kimi-K3',
    id: 'kimi-k3',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput', rate: 3.07, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.31, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 15.32, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
];

export const allModels = [...sinogateChatModels];

export default allModels;
