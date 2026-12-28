import type { AIASRModelCard, AIChatModelCard, AIEmbeddingModelCard } from '../types/aiModel';

// GreenPT publishes prices in EUR. USD estimates use the 2026-12-28 ECB rate of 1.0677.
// https://docs.greenpt.ai/pricing
// https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/eurofxref-graph-usd.en.html
// https://docs.greenpt.ai/model-limits
const greenptChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'DeepSeek V4.1 Flash 1214 for coding and tool use on GreenPT’s EU endpoint. Accepts Pro Max plan keys and API credits.',
    displayName: 'DeepSeek V4.1 Flash 1214',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4.1',
    id: 'deepseek-v4.1-flash-1214',
    maxOutput: 262_144,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.074739, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.363018, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.430718, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-12-14',
    settings: {
      disabledParams: ['presence_penalty'],
      extendParams: ['deepseekV4ReasoningEffort'],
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
    description: 'GLM-5.4 for agentic coding on GreenPT’s EU endpoint. Requires API credits.',
    displayName: 'GLM-5.4',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.4',
    id: 'glm-5.4',
    maxOutput: 128_000,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.21354, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.28124, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.217415, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-12-24',
    settings: {
      disabledParams: ['presence_penalty'],
      extendParams: ['glm5_2ReasoningEffort'],
    },
    type: 'chat',
  },
];

const greenptEmbeddingModels: AIEmbeddingModelCard[] = [
  {
    contextWindowTokens: 32_768,
    description:
      'GreenPT multilingual dense embedding model for semantic search, retrieval, clustering, and RAG.',
    displayName: 'Green Embedding',
    enabled: true,
    family: 'qwen',
    id: 'green-embedding',
    maxDimension: 2560,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.21354, strategy: 'fixed', unit: 'millionTokens' }],
    },
    releasedAt: '2025-06-01',
    type: 'embedding',
  },
];

// Base rate for prerecorded, monolingual audio. Live and multilingual rates differ.
const greenptASRModels: AIASRModelCard[] = [
  {
    description: 'GreenPT speech-to-text model for pre-recorded and live transcription.',
    displayName: 'GreenS',
    enabled: true,
    id: 'green-s',
    pricing: {
      currency: 'USD',
      units: [{ name: 'audioInput', rate: 0.0000682142, strategy: 'fixed', unit: 'second' }],
    },
    releasedAt: '2025-01-01',
    type: 'asr',
  },
  {
    description: 'GreenPT advanced speech-to-text model with multilingual transcription support.',
    displayName: 'GreenS Pro',
    enabled: true,
    id: 'green-s-pro',
    pricing: {
      currency: 'USD',
      units: [{ name: 'audioInput', rate: 0.0000682142, strategy: 'fixed', unit: 'second' }],
    },
    releasedAt: '2025-01-01',
    type: 'asr',
  },
];

export const allModels = [...greenptChatModels, ...greenptEmbeddingModels, ...greenptASRModels];

export default allModels;
