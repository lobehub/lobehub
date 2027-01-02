import type { AIChatModelCard } from '../types/aiModel';

// Sidehop serves open-weight and uncensored models on one OpenAI-compatible endpoint.
// IDs, context windows and USD prices from GET https://api.sidehop.com/v1/models (2027-01-01).
// The decisions model (clef-2) is served on /v1/decisions, not chat, so it is not listed.
// https://sidehop.com/models/

const sidehopChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_048_576,
    displayName: 'DeepSeek V4.1 Flash 1214',
    id: 'deepseek-v4.1-flash-1214',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.075, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Kimi K3.1 Pro',
    enabled: true,
    id: 'kimi-k3.1-pro',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.81, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.01, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Kimi K3.2 Flash',
    id: 'kimi-k3.2-flash',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.29, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.16, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'DeepSeek V4.1 Flash',
    enabled: true,
    id: 'deepseek-v4.1-flash',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.075, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.26, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'DeepSeek V4 Pro 0813',
    id: 'deepseek-v4-pro-0813',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.27, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'DeepSeek V4 Pro',
    id: 'deepseek-v4-pro',
    pricing: {
      units: [
        { name: 'textInput', rate: 1.07, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.14, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 163_840,
    displayName: 'DeepSeek V3.2',
    id: 'deepseek-v3.2',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.21, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'DeepSeek V4 Flash 0731',
    id: 'deepseek-v4-flash-0731',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.19, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'DeepSeek V4 Flash',
    id: 'deepseek-v4-flash',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.08, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.17, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'DeepSeek V4.1 Flash 1017',
    id: 'deepseek-v4.1-flash-1017',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.38, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Kimi K3',
    id: 'kimi-k3',
    pricing: {
      units: [
        { name: 'textInput', rate: 1.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 6.01, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'GLM-5.4',
    id: 'glm-5.4',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.69, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.14, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'GLM-5.3',
    enabled: true,
    id: 'glm-5.3',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.47, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.57, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 262_144,
    displayName: 'GLM-5.3 Flash',
    id: 'glm-5.3-flash',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.55, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'GLM-5.2',
    id: 'glm-5.2',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.49, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.21, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'MiniMax M4',
    id: 'minimax-m4',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.29, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.12, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'MiniMax M3.1 Flash',
    enabled: true,
    id: 'minimax-m3.1-flash',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.59, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Muse Ember 1.1',
    id: 'muse-ember-1.1',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.07, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.35, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Ergo 1.0',
    id: 'ergo-1.0',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.6, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.8, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Mistral 5 Flash',
    id: 'mistral-5-flash',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.07, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.19, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Muse Glimmer 1.5',
    id: 'muse-glimmer-1.5',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.21, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.81, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 131_072,
    displayName: 'gpt-oss-120b',
    id: 'gpt-oss-120b',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.4, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 131_072,
    displayName: 'gpt-oss-20b',
    enabled: true,
    id: 'gpt-oss-20b',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.03, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 262_144,
    displayName: 'Qwen3.5 9B',
    id: 'qwen3.5-9b',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 131_072,
    displayName: 'Qwen3 235B A22B 2507',
    id: 'qwen3-235b-a22b-2507',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.08, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.48, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Qwen4 35B A3B',
    id: 'qwen4-35b-a3b',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.04, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 262_144,
    displayName: 'Qwen3.8 27B',
    id: 'qwen3.8-27b',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.12, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'Qwen3.8 Flash',
    id: 'qwen3.8-flash',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.34, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 262_144,
    displayName: 'Gemma 4 31B',
    id: 'gemma-4-31b',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 262_144,
    displayName: 'Gemma 4 26B A4B',
    id: 'gemma-4-26b-a4b',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.08, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'DeepSeek V4.1 Flash 1214 Uncensored',
    enabled: true,
    id: 'deepseek-v4.1-flash-1214-uncensored',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.51, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 262_144,
    displayName: 'GLM-5.3 Flash Uncensored',
    id: 'glm-5.3-flash-uncensored',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.4, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 500_000,
    displayName: 'GLM-5.3 Uncensored',
    id: 'glm-5.3-uncensored',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.82, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'GLM-5.4 Uncensored',
    id: 'glm-5.4-uncensored',
    pricing: {
      units: [
        { name: 'textInput', rate: 1.08, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.58, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'Abliterated Large Flash v2',
    id: 'abliterated-large-flash-v2',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'Abliterated Large v2',
    id: 'abliterated-large-v2',
    pricing: {
      units: [
        { name: 'textInput', rate: 1.85, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'Abliterated Large Flash',
    id: 'abliterated-large-flash',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'DeepSeek V4.1 Flash 1017 Uncensored',
    id: 'deepseek-v4.1-flash-1017-uncensored',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.82, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'Qwen3.6 Plus Uncensored',
    id: 'qwen3.6-plus-uncensored',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.39, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.3, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Qwen4 35B A3B Uncensored',
    id: 'qwen4-35b-a3b-uncensored',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.06, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.22, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      structuredOutput: true,
    },
    contextWindowTokens: 262_144,
    displayName: 'Gemma 4 26B A4B Uncensored',
    id: 'gemma-4-26b-a4b-uncensored',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.12, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.55, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 200_000,
    displayName: 'GLM-4.7 Flash Heretic',
    id: 'glm-4.7-flash-heretic',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.25, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      structuredOutput: true,
    },
    contextWindowTokens: 128_000,
    displayName: 'Venice Uncensored 1.2',
    id: 'venice-uncensored-1.2',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.13, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.56, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      structuredOutput: true,
    },
    contextWindowTokens: 128_000,
    displayName: 'Venice Uncensored Role Play',
    id: 'venice-uncensored-role-play',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.31, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.24, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Kimi K3.1 Pro Abliterated',
    id: 'kimi-k3.1-pro-abliterated',
    pricing: {
      units: [
        { name: 'textInput', rate: 1.49, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 7.44, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_000_000,
    displayName: 'Arlen-1',
    id: 'arlen-1',
    pricing: {
      units: [
        { name: 'textInput', rate: 2.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 9.15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
];

export const allModels = [...sidehopChatModels];

export default allModels;
