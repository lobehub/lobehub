import type { AIChatModelCard } from '../../types/aiModel';

export const openrouterCnVendorModels: AIChatModelCard[] = [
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
    id: 'minimax/minimax-m4',
    // OpenRouter serves a larger output limit than the native API (262,144).
    maxOutput: 524_288,
    /** @see https://openrouter.ai/minimax/minimax-m4 */
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.8, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-12-03',
    settings: {
      reasoningEffort: { default: 'max', levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    },
    type: 'chat',
  },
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
      'Step 5 is StepFun’s flagship model for agentic work. It accepts text, image, and video input with a 1M context window and supports five reasoning effort levels.',
    displayName: 'Step 5',
    enabled: true,
    family: 'step',
    generation: 'step-5',
    id: 'stepfun/step-5',
    maxOutput: 64_000,
    /** @see https://openrouter.ai/stepfun/step-5 */
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.7, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-12-01',
    settings: {
      reasoningEffort: { levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      video: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'GLM-5.4 is Z.ai’s flagship model with native image and video understanding, always-on thinking, and strong coding and agentic capability.',
    displayName: 'GLM-5.4',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.4',
    id: 'z-ai/glm-5.4',
    maxOutput: 131_072,
    /** @see https://openrouter.ai/z-ai/glm-5.4 */
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.26, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.4, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.4, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-23',
    settings: {
      reasoningEffort: { controlsThinking: true, default: 'max', levels: ['low', 'high', 'max'] },
    },
    type: 'chat',
  },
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
      'Qwen4 Max is the flagship model in Alibaba’s Qwen4 series. It accepts text, image, and video input, offers a 1M context window, and reasons by default.',
    displayName: 'Qwen4 Max',
    enabled: true,
    family: 'qwen',
    generation: 'qwen4',
    id: 'qwen/qwen4-max',
    maxOutput: 131_072,
    /** @see https://openrouter.ai/qwen/qwen4-max */
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.07125, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.425, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.275, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheWrite', rate: 1.78125, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-16',
    settings: {
      reasoningEffort: {
        controlsThinking: true,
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
      'Hy4 flash is a cost-efficient variant of Tencent Hy4 with lower latency and cost, targeting code assistance and agent workloads.',
    displayName: 'Hy4 flash',
    enabled: true,
    family: 'hunyuan',
    generation: 'hunyuan-4',
    id: 'tencent/hy4-flash',
    maxOutput: 65_536,
    /** @see https://openrouter.ai/tencent/hy4-flash */
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.003, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.07, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.281, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-16',
    // OpenRouter exposes only a boolean reasoning flag for this model, so no effort control.
    type: 'chat',
  },
];
