import type { AIChatModelCard } from '../types/aiModel';

// Limits and prices: https://api.atlara.ai/v1/model-catalogue (public, no key; 2026-11-29)
const atlaraChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      "Zhipu's open-weight 753B-parameter Mixture-of-Experts flagship for software engineering, coding and long-horizon agent tasks, with a 1M-token context.",
    displayName: 'GLM 5.3',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.3',
    id: 'GLM-5.3',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.624, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.6, strategy: 'fixed', unit: 'millionTokens' },
      ],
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
      "DeepSeek's fast, low-cost V4.1 Mixture-of-Experts model with tool calling, hybrid thinking and image understanding, with a 1M-token context.",
    displayName: 'DeepSeek V4.1 Flash',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'DeepSeek-V4.1-Flash',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.156, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.468, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      "DeepSeek's V4 flagship Mixture-of-Experts model (1.6T total, 49B active parameters) for advanced reasoning and coding, with a 1M-token context.",
    displayName: 'DeepSeek V4 Pro',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek/deepseek-v4-pro',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.4576, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.9048, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 256_000,
    description:
      "NVIDIA's 550B-parameter hybrid Mamba-Transformer Mixture-of-Experts model for agentic reasoning, coding and tool calling.",
    displayName: 'Nemotron 3 Ultra 550B A55B',
    enabled: true,
    id: 'NVIDIA-Nemotron-3-Ultra-550B-A55B',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.52, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.288, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 262_144,
    description:
      'Qwen 3.5 122B Mixture-of-Experts model (10B active parameters) with vision, tool calling and thinking.',
    displayName: 'Qwen3.5 122B A10B',
    enabled: true,
    family: 'qwen',
    generation: 'qwen3.5',
    id: 'qwen3.5:122b',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.312, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.248, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      "Moonshot AI's Kimi K3.1 Pro with tool calling, vision and thinking, for coding and long-horizon agent tasks, with a 1M-token context.",
    displayName: 'Kimi K3.1 Pro',
    enabled: true,
    family: 'kimi',
    generation: 'kimi-k3.1',
    id: 'moonshotai/kimi-k3.1-pro',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 2.08, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 10.4, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 262_144,
    description:
      "Google's Gemma 4 26B Mixture-of-Experts model (4B active parameters): fast, with vision, tool calling and thinking.",
    displayName: 'Gemma 4 26B A4B',
    enabled: true,
    family: 'gemma',
    generation: 'gemma-4',
    id: 'gemma4:26b',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.104, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.208, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576,
    description:
      "Meta's open multimodal Mixture-of-Experts model (128 experts, 17B active parameters) with vision and a 1M-token context.",
    displayName: 'Llama 4 Maverick',
    enabled: true,
    family: 'llama',
    generation: 'llama-4',
    id: 'meta-llama/llama-4-maverick',
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput', rate: 0.156, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.624, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
];

export const allModels = [...atlaraChatModels];

export default allModels;
