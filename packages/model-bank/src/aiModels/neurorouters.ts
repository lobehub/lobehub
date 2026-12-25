import type { AIChatModelCard } from '../types/aiModel';

// ref: https://neurorouters.com/models (USD per 1M tokens)
const neuroroutersChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 128_000,
    description:
      'GPT-4o is OpenAI flagship multimodal chat model supporting text and image inputs with tool calling.',
    displayName: 'GPT-4o',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-4o',
    id: 'openai/gpt-4o',
    maxOutput: 16_384,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 2.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 10, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2024-05-13',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'Claude Sonnet 4.5 is Anthropic Sonnet model optimized for real-world agents, coding workflows, vision input, and tool calling with a 1M context window.',
    displayName: 'Claude Sonnet 4.5',
    enabled: true,
    family: 'claude-sonnet',
    generation: 'claude-4.5',
    id: 'anthropic/claude-sonnet-4.5',
    maxOutput: 64_000,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2025-09-29',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Gemini 2.5 Flash-Lite is a lightweight multimodal reasoning model in the Gemini 2.5 family built for low latency and cost efficiency.',
    displayName: 'Gemini 2.5 Flash-Lite',
    enabled: true,
    family: 'gemini',
    generation: 'gemini-2.5',
    id: 'google/gemini-2.5-flash-lite',
    maxOutput: 65_536,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.4, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2025-07-22',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 163_840,
    description:
      'DeepSeek V3 0324 is a 685B-parameter mixture-of-experts chat model with strong general reasoning, coding performance, and tool calling.',
    displayName: 'DeepSeek V3 0324',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v3',
    id: 'deepseek/deepseek-chat-v3-0324',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.25, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2025-03-24',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 262_144,
    description:
      'Qwen3-VL-8B-Instruct is a compact multimodal vision-language model built for understanding text and images with tool calling.',
    displayName: 'Qwen3 VL 8B Instruct',
    enabled: true,
    family: 'qwen',
    generation: 'qwen3',
    id: 'qwen/qwen3-vl-8b-instruct',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.25, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2025-10-14',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Qwen4 35B A3B Abliterated is a direct-hosted zero-retention variant served by Muken with a 1M context window and tool calling.',
    displayName: 'Qwen4 35B A3B Abliterated',
    enabled: true,
    family: 'qwen',
    generation: 'qwen4',
    id: 'muken/qwen4-35b-a3b-abliterated',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.02, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.06, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-12-23',
    type: 'chat',
  },
  {
    contextWindowTokens: 1_048_576,
    description:
      'DeepSeek V4.1 Flash Abliterated is a direct-hosted zero-retention variant served by Muken with a 1M context window.',
    displayName: 'DeepSeek V4.1 Flash Abliterated',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'muken/deepseek-v4.1-flash-abliterated',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.02, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.06, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-12-22',
    type: 'chat',
  },
];

export const allModels = [...neuroroutersChatModels];

export default allModels;
