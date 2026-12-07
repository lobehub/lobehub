import type { AIChatModelCard } from '../types/aiModel';

// https://api.inference.net/v1/models
const inferencenetChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 1_040_000,
    displayName: 'DeepSeek V4.1 Flash',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4.1-flash-1017',
    maxOutput: 393_216,
    organization: 'deepseek',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.007, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.08, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.635, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 1_040_000,
    displayName: 'DeepSeek V4.1 Flash Cyber',
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4.1-flash-1017-cyber',
    maxOutput: 393_216,
    organization: 'deepseek',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.007, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'Kimi K3.1 Pro',
    enabled: true,
    family: 'kimi',
    generation: 'kimi-k3',
    id: 'moonshotai/kimi-k3.1-pro',
    maxOutput: 1_048_576,
    organization: 'moonshotai',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.198, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.8, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 9, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'GLM-5.3',
    enabled: true,
    family: 'glm',
    generation: 'glm-5',
    id: 'glm-5.3',
    maxOutput: 943_718,
    organization: 'zhipu',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.064, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.321, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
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
    displayName: 'GLM-5.3 Flash',
    enabled: true,
    family: 'glm',
    generation: 'glm-5',
    id: 'glm-5.3-flash',
    maxOutput: 262_144,
    organization: 'zhipu',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.03, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.35, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {},
    contextWindowTokens: 128_000,
    displayName: 'Schematron V2 Turbo',
    family: 'schematron',
    generation: 'schematron-v2',
    id: 'inference-net/schematron-v2-turbo',
    maxOutput: 8192,
    organization: 'inference-net',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.03, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.03, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
];

export const allModels = [...inferencenetChatModels];

export default allModels;
