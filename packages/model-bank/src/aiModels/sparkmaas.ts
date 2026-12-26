import type { AIChatModelCard } from '../types/aiModel';

// API and pricing: https://maas.xfyun.cn/modelSquare (2026-12-09).
export const sparkmaas: AIChatModelCard[] = [
  {
    abilities: { functionCall: true, reasoning: true },
    contextWindowTokens: 1_024_000,
    description:
      'Spark-X2.6 is a text reasoning model from tokenspark, available through SparkMaaS with tool calling and a 1M context window.',
    displayName: 'Spark-X2.6',
    enabled: true,
    family: 'spark',
    id: 'spark-x2.6',
    maxOutput: 262_144,
    pricing: {
      currency: 'CNY',
      // Promotional rates end on 2026-12-31 at 10:00 Asia/Shanghai (UTC+08:00).
      units: [
        { name: 'textInput', rate: 0.9, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.08, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.6, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-20',
    settings: {
      disabledParams: ['temperature', 'top_p'],
      extendParams: ['thinking'],
    },
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true },
    contextWindowTokens: 1_024_000,
    description:
      'Spark-X2.6-4B is an open-weight text reasoning model from tokenspark. Its SparkMaaS API supports tool calling and offers free input and output tokens.',
    displayName: 'Spark-X2.6-4B',
    enabled: true,
    family: 'spark',
    id: 'spark-x2.6-4b',
    maxOutput: 262_144,
    pricing: {
      currency: 'CNY',
      units: [
        { name: 'textInput', rate: 0, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-10-21',
    settings: {
      disabledParams: ['temperature', 'top_p'],
      extendParams: ['thinking'],
    },
    type: 'chat',
  },
];

export const allModels = sparkmaas;
