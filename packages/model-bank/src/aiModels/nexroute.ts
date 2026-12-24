import type {
  AIASRModelCard,
  AIChatModelCard,
  AIEmbeddingModelCard,
  AIImageModelCard,
  AITTSModelCard,
} from '../types/aiModel';

// https://nexroute.run/v1/models — prices in USD as published there on 2026-12-24

const nexrouteChatModels: AIChatModelCard[] = [
  {
    abilities: {
      reasoning: true,
    },
    description: 'An instruction-tuned 26B open model built for high intelligence per parameter.',
    displayName: 'gemma-4-26b-a4b-it',
    enabled: true,
    id: 'gemma-4-26b-a4b-it',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.016439, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.060276, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    description: 'A 27B model tuned for the languages of Southeast Asia.',
    displayName: 'gemma-sea-lion-v4-27b-it',
    enabled: true,
    id: 'gemma-sea-lion-v4-27b-it',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.0957273, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.1513635, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      reasoning: true,
    },
    description: 'Fast multilingual chat with a 131K context and multi-turn tool calling.',
    displayName: 'glm-4.7-flash',
    enabled: true,
    id: 'glm-4.7-flash',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.0165, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.1090908, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      reasoning: true,
    },
    description: '120B open-weight reasoning model for production and agentic tasks.',
    displayName: 'gpt-oss-120b',
    enabled: true,
    id: 'gpt-oss-120b',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.015, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.075, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      reasoning: true,
    },
    description: '20B open-weight reasoning model built for low latency.',
    displayName: 'gpt-oss-20b',
    enabled: true,
    id: 'gpt-oss-20b',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.0085, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.0425, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    description: 'Compact instruct model with strong function calling for RAG and agents.',
    displayName: 'granite-4.0-h-micro',
    enabled: true,
    id: 'granite-4.0-h-micro',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.0046365, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.0305454, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    description: 'A 70B instruction model in fp8, tuned for speed.',
    displayName: 'llama-3.3-70b-instruct-fp8-fast',
    enabled: true,
    id: 'llama-3.3-70b-instruct-fp8-fast',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.16, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      vision: true,
    },
    description: '17B MoE instruction model with native text and image understanding.',
    displayName: 'llama-4-scout-17b-16e-instruct',
    enabled: true,
    id: 'llama-4-scout-17b-16e-instruct',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.04, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      reasoning: true,
      vision: true,
    },
    description: 'Fast 9B vision model for detection, pointing, OCR and structured output.',
    displayName: 'moondream3.1-9b-a2b',
    enabled: true,
    id: 'moondream3.1-9b-a2b',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.0818181, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.2727273, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    description: 'A compact model tuned for voice-agent conversations.',
    displayName: 'phonellm-mini-alpha-2',
    enabled: true,
    id: 'phonellm-mini-alpha-2',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.0163635, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.0654546, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    description: 'A 32B code model for generation, review and debugging.',
    displayName: 'qwen2.5-coder-32b-instruct',
    enabled: true,
    id: 'qwen2.5-coder-32b-instruct',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.18, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.2727273, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      reasoning: true,
      vision: true,
    },
    description: 'A 27B model with vision for general text, reasoning and agentic work.',
    displayName: 'qwen3.8-27b',
    enabled: true,
    id: 'qwen3.8-27b',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.0175, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.525, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
];

const nexrouteEmbeddingModels: AIEmbeddingModelCard[] = [
  {
    description: 'English text embeddings in 768 dimensions for search and RAG.',
    displayName: 'bge-base-en-v1.5',
    enabled: true,
    id: 'bge-base-en-v1.5',
    maxDimension: 768,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.0025, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
  {
    description: 'Large English text embeddings in 1024 dimensions for search and RAG.',
    displayName: 'bge-large-en-v1.5',
    enabled: true,
    id: 'bge-large-en-v1.5',
    maxDimension: 1024,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.005, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
  {
    description: 'Multilingual embeddings for retrieval, RAG and reranking.',
    displayName: 'bge-m3',
    enabled: true,
    id: 'bge-m3',
    maxDimension: 1024,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.0032181, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
  {
    description: 'Fast English text embeddings in 384 dimensions.',
    displayName: 'bge-small-en-v1.5',
    enabled: true,
    id: 'bge-small-en-v1.5',
    maxDimension: 384,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.0055092, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
  {
    description: 'Text embeddings in 768 dimensions from a multimodal embedding model.',
    displayName: 'embeddinggemma-2',
    enabled: true,
    id: 'embeddinggemma-2',
    maxDimension: 768,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.0004608, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
  {
    description: 'Japanese text embeddings for search, classification and clustering.',
    displayName: 'plamo-embedding-1b',
    enabled: true,
    id: 'plamo-embedding-1b',
    maxDimension: 2048,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.0050727, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
  {
    description: 'Compact multilingual embeddings for retrieval and ranking.',
    displayName: 'qwen3-embedding-0.6b',
    enabled: true,
    id: 'qwen3-embedding-0.6b',
    maxDimension: 1024,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.0032181, strategy: 'fixed', unit: 'millionTokens' }],
    },
    type: 'embedding',
  },
];

const nexrouteImageModels: AIImageModelCard[] = [
  {
    description: 'Fast text-to-image generation from a text description.',
    displayName: 'flux-1-schnell',
    enabled: true,
    id: 'flux-1-schnell',
    pricing: {
      currency: 'USD',
      units: [{ name: 'imageGeneration', rate: 0.001, strategy: 'fixed', unit: 'image' }],
    },
    type: 'image',
  },
  {
    description: 'High-end image generation with multi-reference support and fine detail.',
    displayName: 'flux-2-dev',
    enabled: true,
    id: 'flux-2-dev',
    pricing: {
      currency: 'USD',
      units: [{ name: 'imageGeneration', rate: 0.0224727, strategy: 'fixed', unit: 'image' }],
    },
    type: 'image',
  },
  {
    description: 'Ultra-fast distilled image generation and editing in one model.',
    displayName: 'flux-2-klein-4b',
    enabled: true,
    id: 'flux-2-klein-4b',
    pricing: {
      currency: 'USD',
      units: [{ name: 'imageGeneration', rate: 0.001, strategy: 'fixed', unit: 'image' }],
    },
    type: 'image',
  },
  {
    description: '9B image generation and editing with multi-reference support.',
    displayName: 'flux-2-klein-9b',
    enabled: true,
    id: 'flux-2-klein-9b',
    pricing: {
      currency: 'USD',
      units: [{ name: 'imageGeneration', rate: 0.003, strategy: 'fixed', unit: 'image' }],
    },
    type: 'image',
  },
];

const nexrouteTTSModels: AITTSModelCard[] = [
  {
    description: 'Context-aware text-to-speech with natural pacing and expressiveness (English).',
    displayName: 'aura-2-en',
    enabled: true,
    id: 'aura-2-en',
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 15, strategy: 'fixed', unit: 'millionCharacters' }],
    },
    type: 'tts',
  },
  {
    description: 'Context-aware text-to-speech with natural pacing and expressiveness (Spanish).',
    displayName: 'aura-2-es',
    enabled: true,
    id: 'aura-2-es',
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 15, strategy: 'fixed', unit: 'millionCharacters' }],
    },
    type: 'tts',
  },
];

const nexrouteASRModels: AIASRModelCard[] = [
  {
    description: 'Speech-to-text transcription for real-time and recorded audio.',
    displayName: 'nova-3',
    enabled: true,
    id: 'nova-3',
    // $0.00215 per minute => $0.0000358333 per second
    pricing: {
      currency: 'USD',
      units: [{ name: 'audioInput', rate: 0.0000358333, strategy: 'fixed', unit: 'second' }],
    },
    type: 'asr',
  },
  {
    description: 'General-purpose multilingual speech recognition and translation.',
    displayName: 'whisper',
    enabled: true,
    id: 'whisper',
    // $0.000225 per minute => $0.00000375 per second
    pricing: {
      currency: 'USD',
      units: [{ name: 'audioInput', rate: 0.00000375, strategy: 'fixed', unit: 'second' }],
    },
    type: 'asr',
  },
  {
    description: 'Fast multilingual speech-to-text transcription and translation.',
    displayName: 'whisper-large-v3-turbo',
    enabled: true,
    id: 'whisper-large-v3-turbo',
    // $0.000099 per minute => $0.00000165 per second
    pricing: {
      currency: 'USD',
      units: [{ name: 'audioInput', rate: 0.00000165, strategy: 'fixed', unit: 'second' }],
    },
    type: 'asr',
  },
];

export const allModels = [
  ...nexrouteChatModels,
  ...nexrouteEmbeddingModels,
  ...nexrouteImageModels,
  ...nexrouteTTSModels,
  ...nexrouteASRModels,
];

export default allModels;
