import type { AIChatModelCard } from '../types/aiModel';

/**
 * Curated flagship chat models available through GetAPI (https://getapi.pro).
 * Model IDs, context limits, max output limits, and USD pricing are sourced from
 * https://getapi.pro/api/public/pricing.json and /api/public/catalog (2026-12-27).
 * Additional models published on GetAPI are loaded dynamically via Fetch models.
 */
const getapiChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'Anthropic flagship reasoning and coding model routed via native /v1/messages with prompt caching preserved.',
    displayName: 'Claude Opus 5.6',
    enabled: true,
    family: 'claude',
    generation: 'claude-5.6',
    id: 'anthropic/claude-opus-5.6',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheWrite', rate: 1.25, strategy: 'fixed', unit: 'millionTokens' },
      ],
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
    contextWindowTokens: 1_000_000,
    description:
      'Balanced Claude coding and agent model routed via native /v1/messages with 5m/1h prompt caching.',
    displayName: 'Claude Sonnet 5.6',
    enabled: true,
    family: 'claude',
    generation: 'claude-5.6',
    id: 'anthropic/claude-sonnet-5.6',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.025, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheWrite', rate: 0.625, strategy: 'fixed', unit: 'millionTokens' },
      ],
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
    contextWindowTokens: 1_000_000,
    description: 'Fast, low-cost Claude model routed via native /v1/messages.',
    displayName: 'Claude Haiku 5.5',
    family: 'claude',
    generation: 'claude-5.5',
    id: 'anthropic/claude-haiku-5.5',
    maxOutput: 128_000,
    pricing: {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.025, upTo: 100_000 },
            { rate: 0.125, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.125, upTo: 100_000 },
            { rate: 0.625, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          strategy: 'tiered',
          tiers: [
            { rate: 0.0025, upTo: 100_000 },
            { rate: 0.0125, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheWrite',
          strategy: 'tiered',
          tiers: [
            { rate: 0.03125, upTo: 100_000 },
            { rate: 0.15625, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
      ],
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
    contextWindowTokens: 922_000,
    description:
      'OpenAI frontier reasoning model routed via native Responses API with 30m/12h prompt caching.',
    displayName: 'GPT-6.3 Astra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.3',
    id: 'openai/gpt-6.3-astra',
    maxOutput: 128_000,
    pricing: {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.64, upTo: 272_000 },
            { rate: 1.28, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [
            { rate: 3.2, upTo: 272_000 },
            { rate: 4.8, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          strategy: 'tiered',
          tiers: [
            { rate: 0.032, upTo: 272_000 },
            { rate: 0.064, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheWrite',
          strategy: 'tiered',
          tiers: [
            { rate: 0.8, upTo: 272_000 },
            { rate: 1.6, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
      ],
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
    contextWindowTokens: 922_000,
    description: 'Cost-efficient GPT-6.1 model for everyday coding and structured agent runs.',
    displayName: 'GPT-6.1 Terra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.1',
    id: 'openai/gpt-6.1-terra',
    maxOutput: 128_000,
    pricing: {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.08, upTo: 272_000 },
            { rate: 0.16, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.4, upTo: 272_000 },
            { rate: 0.6, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          strategy: 'tiered',
          tiers: [
            { rate: 0.004, upTo: 272_000 },
            { rate: 0.008, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheWrite',
          strategy: 'tiered',
          tiers: [
            { rate: 0.1, upTo: 272_000 },
            { rate: 0.2, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
      ],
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
    contextWindowTokens: 922_000,
    description: 'Lightweight, high-throughput GPT-6 model used as the default connection check.',
    displayName: 'GPT-6 Luna',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6',
    id: 'openai/gpt-6-luna',
    maxOutput: 128_000,
    pricing: {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.008, upTo: 272_000 },
            { rate: 0.016, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.04, upTo: 272_000 },
            { rate: 0.06, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          strategy: 'tiered',
          tiers: [
            { rate: 0.0008, upTo: 272_000 },
            { rate: 0.0016, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheWrite',
          strategy: 'tiered',
          tiers: [
            { rate: 0.01, upTo: 272_000 },
            { rate: 0.02, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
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
    description: 'Google Gemini 4 flagship multimodal model routed via native Gemini REST.',
    displayName: 'Gemini 4 Carbon',
    enabled: true,
    family: 'gemini',
    generation: 'gemini-4',
    id: 'google/gemini-4-carbon',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'DeepSeek V4 Pro reasoning model via OpenAI-compatible /v1/chat/completions (peak rates shown; off-peak is lower).',
    displayName: 'DeepSeek V4 Pro 0813',
    family: 'deepseek',
    generation: 'deepseek-v4',
    id: 'deepseek/deepseek-v4-pro-0813',
    maxOutput: 393_216,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.924, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.772, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.044, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_000_000,
    description: 'MoonshotAI Kimi K3.1 Pro long-context coding and agent model.',
    displayName: 'Kimi K3.1 Pro',
    family: 'kimi',
    generation: 'kimi-k3.1',
    id: 'moonshotai/kimi-k3.1-pro',
    maxOutput: 131_072,
    pricing: {
      units: [
        { name: 'textInput', rate: 1.8, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 9, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.18, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheWrite', rate: 1.8, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_000_000,
    description: 'MiniMax M4 long-context coding and reasoning model.',
    displayName: 'MiniMax M4',
    family: 'minimax',
    generation: 'minimax-m4',
    id: 'minimax/minimax-m4',
    maxOutput: 262_144,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.72, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.79, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.045, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 1_000_000,
    description: 'Alibaba Qwen 4 Max flagship model.',
    displayName: 'Qwen 4 Max',
    family: 'qwen',
    generation: 'qwen4',
    id: 'qwen/qwen4-max',
    maxOutput: 131_072,
    pricing: {
      units: [
        { name: 'textInput', rate: 1.35, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 4.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.0675, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheWrite', rate: 1.6875, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 500_000,
    description: 'xAI Grok 4.7 model routed via OpenAI-compatible Responses API.',
    displayName: 'Grok 4.7',
    family: 'grok',
    generation: 'grok-4.7',
    id: 'x-ai/grok-4.7',
    maxOutput: 500_000,
    pricing: {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.16, upTo: 200_000 },
            { rate: 0.32, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.48, upTo: 200_000 },
            { rate: 0.96, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          strategy: 'tiered',
          tiers: [
            { rate: 0.04, upTo: 200_000 },
            { rate: 0.08, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
      ],
    },
    type: 'chat',
  },
];

export default getapiChatModels;
