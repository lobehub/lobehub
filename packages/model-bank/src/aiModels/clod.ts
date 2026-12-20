import type { AIChatModelCard, AIEmbeddingModelCard } from '../types/aiModel';

// Source: https://app.clod.io/models.json and https://api.clod.io/v1/models (accessed 2026-12-20).
// Prices are USD per 1M tokens as published in the CLōD catalog.
const clodChatModels: AIChatModelCard[] = [
  {
    contextWindowTokens: 1_048_576,
    displayName: 'Beam 1.0 501B A23B',
    enabled: true,
    id: 'clod/beam-1-0-501b-a23b',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.04, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.4, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.2, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_048_576,
    description: 'DeepSeek V4.1 Flash Economy served by BytePlus.',
    displayName: 'DeepSeek V4.1 Flash Economy',
    enabled: true,
    id: 'clod/deepseek-v4-1-flash-economy-261017',
    maxOutput: 393_216,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.005, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.24, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.96, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_048_576,
    description: 'DeepSeek V4 Flash GA served by BytePlus.',
    displayName: 'DeepSeek V4 Flash GA',
    enabled: true,
    id: 'clod/deepseek-v4-flash-ga-260731',
    maxOutput: 393_216,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.014, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.44, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.32, strategy: 'fixed', unit: 'millionTokens' },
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
      'DeepSeek V4 Pro is a highly efficient 1.6T MoE model with 1M context and strong coding, reasoning, and agent performance.',
    displayName: 'DeepSeek V4 Pro',
    enabled: true,
    id: 'clod/deepseek-v4-pro',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.13, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.32, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.96, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_000_000,
    description: 'DeepSeek V4.1 Flash is a fast, low-cost MoE model for chat, coding and agents.',
    displayName: 'DeepSeek V4.1 Flash',
    enabled: true,
    id: 'clod/deepseek-v4p1-flash',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.006, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.2, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 262_144,
    description: 'Seed 2.1 Turbo served by BytePlus.',
    displayName: 'Seed 2.1 Turbo',
    enabled: true,
    id: 'clod/dola-seed-2-1-turbo-260628',
    maxOutput: 262_144,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.5, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 256_000,
    description:
      'Gemma 4 31B Instruct is a mid-size open Gemma variant for instruction following, light reasoning, and efficient deployment via Together.',
    displayName: 'Gemma 4 31B IT',
    enabled: true,
    id: 'clod/gemma-4-31b-it',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.39, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.39, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.97, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_048_576,
    description: 'GLM 5.4 served by BytePlus.',
    displayName: 'GLM 5.4',
    enabled: true,
    id: 'clod/glm-5-4-261123',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.26, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.4, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.4, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_048_575,
    description:
      "GLM 5.2 is ZAI's flagship reasoning model for long-horizon coding agents, with configurable thinking effort, native function calling, and a 131K output budget.",
    displayName: 'GLM 5.2',
    enabled: true,
    id: 'clod/glm-5p2',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.26, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.4, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.4, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_048_575,
    description: "GLM 5.3 is ZAI's flagship open model for long-horizon engineering and agents.",
    displayName: 'GLM 5.3',
    enabled: true,
    id: 'clod/glm-5p3',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.26, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.4, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.4, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_048_575,
    description: 'GLM 5.3 Flash is a fast, economical variant of GLM 5.3.',
    displayName: 'GLM 5.3 Flash',
    enabled: true,
    id: 'clod/glm-5p3-flash',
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
      structuredOutput: true,
    },
    contextWindowTokens: 131_072,
    description:
      'Open-source large-scale language model for high-quality reasoning and generation.',
    displayName: 'GPT OSS 120B',
    enabled: true,
    id: 'clod/gpt-oss-120b',
    maxOutput: 65_536,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.6, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 131_072,
    description:
      'GPT-OSS-20B is a 20B Apache 2.0 model delivering strong reasoning with efficient single-GPU performance.',
    displayName: 'GPT OSS 20B',
    enabled: true,
    id: 'clod/gpt-oss-20b',
    maxOutput: 65_536,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.075, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.075, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    displayName: 'Inkling 2 Small',
    enabled: true,
    id: 'clod/inkling-2-small',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.03, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    displayName: 'Kimi K3',
    enabled: true,
    id: 'clod/kimi-k3',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 15, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_048_576,
    description: "Kimi K3.1 Pro is Moonshot's long-context agentic and coding model.",
    displayName: 'Kimi K3.1 Pro',
    enabled: true,
    id: 'clod/kimi-k3p1-pro',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 10, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 128_000,
    description:
      'A Llama 3.3 instruct turbo model tailored for concise marketing applications, offering efficient generation and prompt responses.',
    displayName: 'Llama 3.3 70B Instruct Turbo',
    enabled: true,
    id: 'clod/llama-3p3-70b-instruct-turbo',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 1.04, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.04, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.04, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 131_072,
    description:
      'A high-throughput Llama 3.1 8B model by Cerebras, designed for trivia, rapid answer generation, and real-time question resolving.',
    displayName: 'Llama 3.1 8B',
    enabled: true,
    id: 'clod/llama3p1-8b',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.18, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.18, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.18, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_048_576,
    description: 'MiniMax M3.1 Flash is a fast agentic and coding model.',
    displayName: 'Minimax M3.1 Flash',
    enabled: true,
    id: 'clod/minimax-m3p1-flash',
    maxOutput: 32_768,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.015, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.6, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 1_048_576,
    description: 'MiniMax M4 (MiniMax API) served by MiniMax.',
    displayName: 'MiniMax M4',
    enabled: true,
    id: 'clod/minimax-m4',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.8, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      vision: true,
    },
    contextWindowTokens: 131_072,
    displayName: 'Muse Glimmer 30B',
    enabled: true,
    id: 'clod/muse-glimmer-30b',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.04, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.35, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.5, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Nemotron 3.5 Super VL',
    enabled: true,
    id: 'clod/nemotron-3p5-super-vl',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.02, strategy: 'fixed', unit: 'millionTokens' },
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
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 262_144,
    description: 'A multimodal AI with tool calling, reasoning mode, 201-language support.',
    displayName: 'Qwen 3.5 9B',
    enabled: true,
    id: 'clod/qwen3p5-9b',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.17, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.17, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.25, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 262_144,
    description: 'Seed 2.0 Code Preview served by BytePlus.',
    displayName: 'Seed 2.0 Code Preview',
    enabled: true,
    id: 'clod/seed-2-0-code-preview-260328',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 6, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 262_144,
    description: 'Seed 2.0 Lite served by BytePlus.',
    displayName: 'Seed 2.0 Lite',
    enabled: true,
    id: 'clod/seed-2-0-lite-260428',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 262_144,
    description: 'Seed 2.0 Mini served by BytePlus.',
    displayName: 'Seed 2.0 Mini',
    enabled: true,
    id: 'clod/seed-2-0-mini-260428',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.04, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.8, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 262_144,
    description: 'Seed 2.0 Pro served by BytePlus.',
    displayName: 'Seed 2.0 Pro',
    enabled: true,
    id: 'clod/seed-2-0-pro-260328',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 6, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 128_000,
    description:
      '26B-parameter (3B active) sparse MoE model optimized for long-context inference, function calling, and multi-step agents.',
    displayName: 'Trinity Mini',
    enabled: true,
    id: 'clod/trinity-mini',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.045, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.045, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
];

const clodEmbeddingModels: AIEmbeddingModelCard[] = [
  {
    contextWindowTokens: 8192,
    displayName: 'BGE-M3',
    enabled: true,
    id: 'clod/bge-m3',
    maxDimension: 1024,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.01, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
  {
    contextWindowTokens: 32_000,
    description: 'Qwen3 Embedding 8B produces multilingual text embeddings.',
    displayName: 'Qwen3 Embedding 8B',
    enabled: true,
    id: 'clod/qwen3-embedding-8b',
    maxDimension: 4096,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.01, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
];

export const allModels: (AIChatModelCard | AIEmbeddingModelCard)[] = [
  ...clodChatModels,
  ...clodEmbeddingModels,
];

export default allModels;
