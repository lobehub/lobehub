import type { AIChatModelCard } from '../../types/aiModel';

/**
 * Qwen4 chat cards. Kept outside `./index.ts`, which is over the 1200-line
 * source limit and must not grow; `index.ts` spreads these first.
 */
export const qwen4ChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      video: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'Qwen4 Max is the flagship model of the Qwen4 series. It accepts text, image, and video input, offers a 1M context window, and thinks by default with adjustable reasoning effort.',
    displayName: 'Qwen4 Max',
    enabled: true,
    family: 'qwen',
    generation: 'qwen4',
    id: 'qwen4-max',
    isOfficial: true,
    // 131,072 in non-thinking mode; 262,144 in thinking mode, which is always on at runtime.
    maxOutput: 262_144,
    /** @see https://www.alibabacloud.com/help/en/model-studio/qwen4-max */
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 1.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.075, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheWrite', rate: 1.875, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-16',
    // Thinking is forced on for Max models newer than 3.8 (isThinkingForcedQwenModel), so no `none` level.
    settings: {
      extendParams: ['preserveThinking'],
      reasoningEffort: { default: 'high', levels: ['low', 'high', 'xhigh'] },
    },
    type: 'chat',
  },
];
