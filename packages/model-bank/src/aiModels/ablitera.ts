import type { AIChatModelCard } from '../types/aiModel';

// https://ablitera.ai/en#models
// https://ablitera.ai/en/docs (context 1,048,576 tokens, max output 131,072, images and tool calls)
const abliteraChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Abliterated (uncensored) version of DeepSeek V4.1 Flash 1214 served by Ablitera. Supports tool calls and image input.',
    displayName: 'DeepSeek V4.1 Flash 1214 (Fast)',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4.1',
    id: 'deepseek-v4.1-flash-abliterated-fast',
    maxOutput: 131_072,
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Abliterated (uncensored) version of DeepSeek V4.1 Flash 1214 served by Ablitera. Supports tool calls and image input.',
    displayName: 'DeepSeek V4.1 Flash 1214',
    family: 'deepseek',
    generation: 'deepseek-v4.1',
    id: 'deepseek-v4.1-flash-abliterated',
    maxOutput: 131_072,
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Abliterated (uncensored) GLM 5.4 served by Ablitera. Supports tool calls and image input.',
    displayName: 'GLM 5.4',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.4',
    id: 'glm-5.4-abliterated',
    maxOutput: 131_072,
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Abliterated (uncensored) Kimi K3.1 Pro served by Ablitera. Supports tool calls and image input.',
    displayName: 'Kimi K3.1 Pro',
    enabled: true,
    family: 'kimi',
    generation: 'kimi-k3.1',
    id: 'kimi-k3.1-pro-abliterated',
    maxOutput: 131_072,
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Abliterated (uncensored) Qwen4 35B served by Ablitera. Supports tool calls and image input.',
    displayName: 'Qwen4 35B',
    enabled: true,
    family: 'qwen',
    generation: 'qwen4',
    id: 'qwen4-35b-abliterated',
    maxOutput: 131_072,
    type: 'chat',
  },
];

export const allModels = [...abliteraChatModels];

export default allModels;
