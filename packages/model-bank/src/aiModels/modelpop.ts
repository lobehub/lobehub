import type { AIChatModelCard } from '../types/aiModel';

const modelpopChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 200_000,
    displayName: 'Claude Opus 5',
    enabled: true,
    id: 'claude-opus-5',
    maxOutput: 64_000,
    pricing: {
      units: [
        { name: 'textInput', rate: 1.55, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 7.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.155, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 200_000,
    displayName: 'Claude Sonnet 5',
    enabled: true,
    id: 'claude-sonnet-5',
    maxOutput: 64_000,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.62, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.062, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 400_000,
    displayName: 'GPT 6.2 Astra',
    enabled: true,
    id: 'gpt-6.2-astra',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput', rate: 1.8, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 9, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.09, strategy: 'fixed', unit: 'millionTokens' },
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
    contextWindowTokens: 400_000,
    displayName: 'GPT 6.1 Terra',
    enabled: true,
    id: 'gpt-6.1-terra',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.19, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.95, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.0095, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Gemini 4 Argon',
    enabled: true,
    id: 'gemini-4-argon',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.52, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.6, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.026, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'DeepSeek V4.1 Flash',
    enabled: true,
    id: 'deepseek-v4.1-flash',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.08, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.32, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.0016, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Grok 4.7',
    enabled: true,
    id: 'grok-4.7',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.52, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.56, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.13, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
];

export const allModels = [...modelpopChatModels];

export default allModels;
