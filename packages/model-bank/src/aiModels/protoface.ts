import type { AIChatModelCard } from '../types/aiModel';

const protofaceChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1048576,
    displayName: 'DeepSeek V4.1 Flash1214',
    enabled: true,
    family: 'deepseek',
    id: 'deepseek/deepseek-v4.1-flash-1214',
    maxOutput: 1048576,
    pricing: {
      currency: 'USD',
      units: [
        {
          name: 'textInput',
          rate: 0.044,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          rate: 0.0012,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          rate: 0.16,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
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
    contextWindowTokens: 1048576,
    displayName: 'Kimi K3.1 Pro',
    enabled: true,
    family: 'moonshot',
    id: 'moonshotai/kimi-k3.1-pro',
    maxOutput: 131072,
    pricing: {
      currency: 'USD',
      units: [
        {
          name: 'textInput',
          rate: 2,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          rate: 0.2,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          rate: 10,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: false,
    },
    contextWindowTokens: 1048576,
    displayName: 'GLM 5.3',
    enabled: true,
    family: 'zhipu',
    id: 'z-ai/glm-5.3',
    maxOutput: 1048576,
    pricing: {
      currency: 'USD',
      units: [
        {
          name: 'textInput',
          rate: 0.9,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          rate: 0.2,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          rate: 4,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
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
    contextWindowTokens: 1048576,
    displayName: 'GLM 5.3 Flash',
    enabled: true,
    family: 'zhipu',
    id: 'z-ai/glm-5.3-flash',
    maxOutput: 196608,
    pricing: {
      currency: 'USD',
      units: [
        {
          name: 'textInput',
          rate: 0.15,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          rate: 0.03,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          rate: 0.5,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
      ],
    },
    type: 'chat',
  },
];

export const allModels = [...protofaceChatModels];

export default allModels;
