import type { AIChatModelCard } from '../types/aiModel';

// Brocoding model list — https://brocod.ing/models
// Prices are USD per 1M tokens, as listed on https://brocod.ing/models.
const brocodingChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'Claude Opus 5.5 is built for long-running agentic coding and knowledge work, outperforming Claude Fable 5.1 on Terminal-Bench 4.0 at a lower price than Claude Opus 5.',
    displayName: 'Claude Opus 5.5',
    enabled: true,
    family: 'claude-opus',
    generation: 'claude-5.5',
    id: 'claude-opus-5.5',
    knowledgeCutoff: '2026-06',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0255, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.4757, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.6972, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-22',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'Claude Sonnet 5.5 is a smarter, more efficient Sonnet that improves on Sonnet 5 in coding and knowledge work at the same base price, with cache reads at half the cost.',
    displayName: 'Claude Sonnet 5.5',
    enabled: true,
    family: 'claude-sonnet',
    generation: 'claude-5.5',
    id: 'claude-sonnet-5.5',
    knowledgeCutoff: '2026-06',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0136, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.183, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.5407, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-28',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      "Claude Fable 5.2 is Anthropic's latest model for demanding reasoning and long-horizon agentic work, priced below Fable 5.1.",
    displayName: 'Claude Fable 5.2',
    enabled: true,
    family: 'claude-mythos',
    generation: 'mythos-5.2',
    id: 'claude-fable-5.2',
    knowledgeCutoff: '2026-06',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0638, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.9655, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.3132, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-09',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_050_000,
    description:
      'GPT-6.2 Sol is an efficient model for everyday work, from coding to running agent workflows at scale.',
    displayName: 'GPT-6.2 Sol',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.2',
    id: 'gpt-6.2-sol',
    knowledgeCutoff: '2026-06',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0037, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.0724, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.3689, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-17',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_050_000,
    description:
      'GPT-6.2 Astra is built for demanding projects in software development, computer use, and professional documents.',
    displayName: 'GPT-6.2 Astra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.2',
    id: 'gpt-6.2-astra',
    knowledgeCutoff: '2026-05',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0146, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.3073, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.5084, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-17',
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
      "Gemini 4 Carbon is Google's strongest model, with state-of-the-art cybersecurity and long-horizon capabilities for sustained agentic coding, multimodal knowledge work, and scientific reasoning.",
    displayName: 'Gemini 4 Carbon',
    enabled: true,
    family: 'gemini',
    generation: 'gemini-4',
    id: 'gemini-4-carbon',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0156, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.336, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 1.2943, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-10',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'DeepSeek V4.1 Flash is the latest fast, cost-efficient member of the V4 family with a 1M context window, hybrid thinking, and native image understanding.',
    displayName: 'DeepSeek V4.1',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek-v4.1',
    maxOutput: 393_216,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0007, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.024, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.1255, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-10',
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
      'Zhipu’s latest flagship model. GLM-5.3 scales post-training with tens of times more long-horizon task environments, ranking first among open-source models on Terminal Bench 3.0, with strong cybersecurity capability.',
    displayName: 'GLM-5.3',
    enabled: true,
    family: 'glm',
    generation: 'glm-5.3',
    id: 'glm-5.3',
    maxOutput: 131_072,
    pricing: {
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.009, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.0522, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.1764, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-08-14',
    type: 'chat',
  },
];

export const allModels = [...brocodingChatModels];

export default allModels;
