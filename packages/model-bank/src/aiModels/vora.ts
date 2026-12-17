import type { AIChatModelCard } from '../types/aiModel';

// ref: https://api.voracompute.com/v1/models
// ref: https://inference.voracompute.com/docs/models
// Flat-rate subscription plan (unlimited tokens on paid plans; no per-token billing).
const voraChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'Multimodal MoE model (35B total, 3B active, FP8) hosted on GPUs in the European Union with 1M native context, vision input, tool calling, and adjustable reasoning.',
    displayName: 'Qwen4 35B-A3B',
    enabled: true,
    family: 'qwen',
    generation: 'qwen4',
    id: 'qwen4-35b-a3b',
    maxOutput: 32_768,
    organization: 'Qwen',
    releasedAt: '2026-10-01',
    settings: {
      reasoningEffort: {
        default: 'medium',
        levels: ['none', 'low', 'medium', 'high'],
      },
    },
    type: 'chat',
  },
];

export const allModels = [...voraChatModels];

export default allModels;
