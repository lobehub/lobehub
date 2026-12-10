import type { AIChatModelCard } from '../types/aiModel';

// https://synap402.com/v1/models
const synap402ChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 131_072,
    description:
      'Qwen3 Coder 30B A3B Instruct, a coding model with tool calls. This is the model the Synap402 free tier serves.',
    displayName: 'Qwen3 Coder 30B A3B',
    enabled: true,
    family: 'qwen',
    generation: 'qwen3',
    id: 'qwen3-coder-30b',
    maxOutput: 131_072,
    organization: 'Qwen',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.0675, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.27, strategy: 'fixed', unit: 'millionTokens' },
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
    description: "OpenAI's open-weight 20B reasoning model.",
    displayName: 'GPT OSS 20B',
    enabled: true,
    family: 'gpt-oss',
    generation: 'gpt-oss',
    id: 'gpt-oss-20b',
    knowledgeCutoff: '2024-06',
    maxOutput: 131_072,
    organization: 'openai',
    pricing: {
      units: [
        { name: 'textInput', rate: 0.017, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.085, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2025-08-06',
    type: 'chat',
  },
];

export const allModels = [...synap402ChatModels];

export default allModels;
