import { type AIChatModelCard } from '../types/aiModel';

// ref: https://platform.minimax.io/docs/coding-plan/intro

const minimaxCodingPlanChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      video: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'MiniMax M4 is MiniMax’s flagship multimodal model for long-horizon coding and agentic work, with native image and video understanding and tunable thinking depth.',
    displayName: 'MiniMax M4',
    enabled: true,
    family: 'minimax',
    generation: 'minimax-m4',
    id: 'MiniMax-M4',
    maxOutput: 262_144,
    organization: 'MiniMax',
    releasedAt: '2026-12-03',
    settings: {
      disabledParams: ['temperature'],
      reasoningEffort: { default: 'max', levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      video: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'MiniMax M3.1 Flash is a fast, low-cost multimodal model with native image and video understanding and tunable thinking depth.',
    displayName: 'MiniMax M3.1 Flash',
    enabled: true,
    family: 'minimax',
    generation: 'minimax-m3.1',
    id: 'MiniMax-M3.1-Flash',
    maxOutput: 524_288,
    organization: 'MiniMax',
    releasedAt: '2026-10-19',
    settings: {
      disabledParams: ['temperature'],
      reasoningEffort: { default: 'max', levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'DeepSeek Flash is a MiniMax Token Plan multimodal model with a 1M context window and tunable thinking depth.',
    displayName: 'DeepSeek Flash',
    enabled: true,
    family: 'minimax',
    generation: 'deepseek-flash',
    id: 'DeepSeek-Flash',
    maxOutput: 393_216,
    organization: 'MiniMax',
    releasedAt: '2026-12-13',
    settings: {
      reasoningEffort: {
        default: 'max',
        levels: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
    },
    type: 'chat',
  },
  // MiniMax retired the M2 line upstream (404 / 2069); kept for existing
  // conversations but no longer enabled by default.
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 204_800,
    description:
      'MiniMax M2.7: Beginning the journey of recursive self-improvement, top real-world engineering capabilities.',
    displayName: 'MiniMax M2.7',
    family: 'minimax',
    generation: 'minimax-m2.7',
    id: 'MiniMax-M2.7',
    maxOutput: 131_072,
    organization: 'MiniMax',
    releasedAt: '2026-03-18',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 204_800,
    description:
      'MiniMax M2.7 Highspeed: Same performance as M2.7 with significantly faster inference.',
    displayName: 'MiniMax M2.7 Highspeed',
    family: 'minimax',
    generation: 'minimax-m2.7',
    id: 'MiniMax-M2.7-highspeed',
    maxOutput: 131_072,
    organization: 'MiniMax',
    releasedAt: '2026-03-18',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 204_800,
    description:
      'MiniMax M2.5: Flagship open-source large model focusing on solving complex real-world tasks.',
    displayName: 'MiniMax M2.5',
    family: 'minimax',
    generation: 'minimax-m2.5',
    id: 'MiniMax-M2.5',
    maxOutput: 131_072,
    organization: 'MiniMax',
    releasedAt: '2026-02-12',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 204_800,
    description: 'MiniMax M2.5 Highspeed: Same performance as M2.5 with faster inference.',
    displayName: 'MiniMax M2.5 Highspeed',
    family: 'minimax',
    generation: 'minimax-m2.5',
    id: 'MiniMax-M2.5-highspeed',
    maxOutput: 131_072,
    organization: 'MiniMax',
    releasedAt: '2026-02-12',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 204_800,
    description: 'MiniMax M2.1: 230B total parameters with 10B activated per inference.',
    displayName: 'MiniMax M2.1',
    family: 'minimax',
    generation: 'minimax-m2.1',
    id: 'MiniMax-M2.1',
    maxOutput: 131_072,
    organization: 'MiniMax',
    releasedAt: '2025-12-23',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 204_800,
    description: 'MiniMax M2: Previous generation model.',
    displayName: 'MiniMax M2',
    family: 'minimax',
    generation: 'minimax-m2',
    id: 'MiniMax-M2',
    maxOutput: 131_072,
    organization: 'MiniMax',
    releasedAt: '2025-12-23',
    type: 'chat',
  },
];

export default minimaxCodingPlanChatModels;
