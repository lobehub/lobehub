import type { AIChatModelCard } from '../types/aiModel';

// Source: https://api.bf16.ai/v1/models and https://bf16.ai/pricing (accessed 2026-12-09)
const bf16ChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Smart router balancing verification index and latency across active bf16.ai models. Billed at the routed model rate.',
    displayName: 'bf16 Auto',
    enabled: true,
    id: 'bf16/auto',
    maxOutput: 65_536,
    releasedAt: '2026-11-01',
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
      'Smart router optimizing for lowest latency and output cost among general-purpose models. Billed at the routed model rate.',
    displayName: 'bf16 Auto (Fast)',
    id: 'bf16/auto:fast',
    maxOutput: 65_536,
    releasedAt: '2026-11-01',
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
      'Smart router optimizing for tool-calling and code adherence. Billed at the routed model rate.',
    displayName: 'bf16 Auto (Coding)',
    id: 'bf16/auto:coding',
    maxOutput: 65_536,
    releasedAt: '2026-11-01',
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
      'Smart router selecting among verified reasoning-capable models. Billed at the routed model rate.',
    displayName: 'bf16 Auto (Reasoning)',
    id: 'bf16/auto:reasoning',
    maxOutput: 65_536,
    releasedAt: '2026-11-01',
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
      'Multimodal (text + vision) uncensored Qwen4 35B-A3B (35B MoE, ~3B active per token, 1M context) for low-cost subagents, bulk pipelines, and screenshot-driven workflows.',
    displayName: 'Qwen4 35B-A3B (Uncensored)',
    enabled: true,
    family: 'qwen',
    generation: 'qwen4',
    id: 'qwen/qwen4-35b-a3b-uncensored',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.02, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.058, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.34, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-12-06',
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
      'High-speed (~155 tok/s) uncensored DeepSeek V4.1 Flash with a 1M context window, multimodal vision, reasoning, and tool calling.',
    displayName: 'DeepSeek V4.1 Flash (Uncensored)',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek/deepseek-v4.1-flash-uncensored',
    maxOutput: 130_000,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.045, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.26, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-12',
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
      'Low-latency fast variant of uncensored DeepSeek V4.1 Flash with a 1M context window, multimodal vision, reasoning, and tool calling.',
    displayName: 'DeepSeek V4.1 Flash (Uncensored Fast)',
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek/deepseek-v4.1-flash-uncensored-fast',
    maxOutput: 130_000,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.055, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.28, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.12, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-14',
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
      'Dedicated bf16.ai edition of multimodal (text + vision) uncensored DeepSeek V4.1 Flash (1017 EXL3 2.5bpw, 1M context, reasoning, and tool calling).',
    displayName: 'DeepSeek V4.1 Flash 1017 EXL3 2.5bpw (bf16)',
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'bf16/deepseek-v4.1-flash-1017-exl3-2.5bpw',
    maxOutput: 65_536,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.0441, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.2548, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.98, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-14',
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
      'Multimodal (text + vision) uncensored GLM-5.3 Flash with a 1M context window (~120 tok/s) and structured JSON schema output.',
    displayName: 'GLM-5.3 Flash Vision (Uncensored)',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.3',
    id: 'zai-org/glm-5.3-flash-uncensored',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.065, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.12, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-12',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      'Full-size uncensored GLM-5.3 text flagship (~85 tok/s, 1M context) for frontier coding, security analysis, and multi-step agentic sessions.',
    displayName: 'GLM-5.3 Flagship (Uncensored)',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.3',
    id: 'zai-org/glm-5.3-uncensored',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.25, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.35, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.2, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-12',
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
      'Multimodal (text + vision) 2.8T MoE uncensored Kimi K3.1 Pro flagship (~52 tok/s, 1M context) for deep agentic reasoning, long-horizon coding, and research synthesis.',
    displayName: 'Kimi K3.1 Pro (Uncensored)',
    enabled: true,
    family: 'kimi',
    generation: 'kimi-k3.1',
    id: 'moonshotai/kimi-k3.1-pro-uncensored',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.28, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.95, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 6.9, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-17',
    type: 'chat',
  },
];

export const allModels = [...bf16ChatModels];

export default allModels;
