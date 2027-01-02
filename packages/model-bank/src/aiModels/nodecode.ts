import type { AIChatModelCard } from '../types/aiModel';

const nodecodeChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Zero-data-retention security and coding model served over an OpenAI-compatible API.',
    displayName: 'Cyber v1',
    enabled: true,
    id: 'nodecode-cyber-v1',
    maxOutput: 131_072,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.33, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.009, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.32, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
];

export const allModels = [...nodecodeChatModels];

export default allModels;
