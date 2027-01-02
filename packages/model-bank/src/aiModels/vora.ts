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
    releasedAt: '2026-12-04',
    // The API calls the first level `off` and also accepts it as `none`.
    settings: {
      reasoningEffort: {
        default: 'high',
        levels: ['none', 'low', 'high', 'xhigh'],
      },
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
    contextWindowTokens: 1_048_576,
    description:
      'Dense multimodal model (30B, NVFP4) hosted on GPUs in the European Union with 1M native context, vision input, tool calling, and reasoning that is always on.',
    displayName: 'Muse Glimmer 1.5 30B',
    enabled: true,
    family: 'muse',
    generation: 'muse-glimmer-1.5',
    id: 'muse-glimmer-1.5-30b',
    // https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B
    knowledgeCutoff: '2026-02',
    maxOutput: 32_768,
    organization: 'Meta',
    releasedAt: '2026-12-18',
    settings: {
      reasoningEffort: {
        default: 'high',
        levels: ['low', 'medium', 'high', 'xhigh'],
      },
    },
    type: 'chat',
  },
];

export const allModels = [...voraChatModels];

export default allModels;
