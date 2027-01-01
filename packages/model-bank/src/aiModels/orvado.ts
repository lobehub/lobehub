import { gptImage2Schema } from '../const/imageParameters';
import type { AIChatModelCard, AiFullModelCard, AIImageModelCard } from '../types/aiModel';
import { gptImage26Schema } from './openai/gptImage26Parameters';

/**
 * Orvado model catalog verified against https://orvado.dev/v1/pricing
 * and https://orvado.dev/openrouter/v1/models (accessed 2027-01-01).
 *
 * Models added later are also discoverable through `GET /v1/models`.
 */
export const orvadoChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'Claude Opus 5.5 via Orvado for long-running agentic coding, complex analysis, and multimodal workflows.',
    displayName: 'Claude Opus 5.5',
    enabled: true,
    family: 'claude-opus',
    generation: 'claude-5.5',
    id: 'claude-opus-5-5',
    knowledgeCutoff: '2026-06',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 5, strategy: 'fixed', unit: 'millionTokens' },
        {
          lookup: { prices: { '1h': 2, '5m': 1.25 }, pricingParams: ['ttl'] },
          name: 'textInput_cacheWrite',
          strategy: 'lookup',
          unit: 'millionTokens',
        },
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
      'Claude Sonnet 5.5 via Orvado balancing intelligence, speed, and cost for coding and general tasks.',
    displayName: 'Claude Sonnet 5.5',
    enabled: true,
    family: 'claude-sonnet',
    generation: 'claude-5.5',
    id: 'claude-sonnet-5-5',
    knowledgeCutoff: '2026-06',
    maxOutput: 128_000,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.05, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.5, strategy: 'fixed', unit: 'millionTokens' },
        {
          lookup: { prices: { '1h': 1, '5m': 0.625 }, pricingParams: ['ttl'] },
          name: 'textInput_cacheWrite',
          strategy: 'lookup',
          unit: 'millionTokens',
        },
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
    },
    contextWindowTokens: 1_050_000,
    description:
      'GPT-6.3 Astra via Orvado for flagship reasoning, software engineering, and research.',
    displayName: 'GPT-6.3 Astra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.3',
    id: 'gpt-6.3-astra',
    knowledgeCutoff: '2026-05',
    maxOutput: 128_000,
    pricing: {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 1.2, upTo: 272_000 },
            { rate: 2.4, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          strategy: 'tiered',
          tiers: [
            { rate: 0.06, upTo: 272_000 },
            { rate: 0.12, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheWrite',
          strategy: 'tiered',
          tiers: [
            { rate: 1.5, upTo: 272_000 },
            { rate: 3, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [
            { rate: 6, upTo: 272_000 },
            { rate: 9, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
      ],
    },
    releasedAt: '2026-12-11',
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
      'GPT-6 Astra via Orvado for complex reasoning, coding, research, and multimodal workflows.',
    displayName: 'GPT-6 Astra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6',
    id: 'gpt-6-astra',
    maxOutput: 128_000,
    pricing: {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 1.5, upTo: 272_000 },
            { rate: 3, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          strategy: 'tiered',
          tiers: [
            { rate: 0.15, upTo: 272_000 },
            { rate: 0.3, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheWrite',
          strategy: 'tiered',
          tiers: [
            { rate: 1.875, upTo: 272_000 },
            { rate: 3.75, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [
            { rate: 7.5, upTo: 272_000 },
            { rate: 11.25, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
      ],
    },
    releasedAt: '2026-09-03',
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
      'GPT-6.1 Sol via Orvado delivering strong coding and reasoning performance at lower cost.',
    displayName: 'GPT-6.1 Sol',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.1',
    id: 'gpt-6.1-sol',
    knowledgeCutoff: '2026-04',
    maxOutput: 128_000,
    pricing: {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 0.3, upTo: 272_000 },
            { rate: 0.6, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          strategy: 'tiered',
          tiers: [
            { rate: 0.015, upTo: 272_000 },
            { rate: 0.03, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheWrite',
          strategy: 'tiered',
          tiers: [
            { rate: 0.375, upTo: 272_000 },
            { rate: 0.75, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [
            { rate: 1.5, upTo: 272_000 },
            { rate: 2.25, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
      ],
    },
    releasedAt: '2026-09-29',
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
      'Gemini 4 Neon via Orvado for high-intelligence reasoning, coding, and multimodal input.',
    displayName: 'Gemini 4 Neon',
    enabled: true,
    family: 'gemini',
    generation: 'gemini-4',
    id: 'gemini-4-neon',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.075, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 1.5, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 7.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-11-18',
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
      'Gemini Helium via Orvado combining speed, efficiency, and strong reasoning for high-volume tasks.',
    displayName: 'Gemini Helium',
    enabled: true,
    family: 'gemini',
    id: 'gemini-helium',
    knowledgeCutoff: '2026-03',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0375, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.75, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-12-18',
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
      'Gemini 4 Hydrogen via Orvado for fast everyday coding, agents, and multimodal workloads.',
    displayName: 'Gemini 4 Hydrogen',
    enabled: true,
    family: 'gemini',
    generation: 'gemini-4',
    id: 'gemini-4-hydrogen',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.0375, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.75, strategy: 'fixed', unit: 'millionTokens' },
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
      video: true,
      vision: true,
    },
    contextWindowTokens: 1_048_576 + 65_536,
    description: 'Gemini 3.8 Flash via Orvado for fast multimodal reasoning and agentic workflows.',
    displayName: 'Gemini 3.8 Flash',
    enabled: true,
    family: 'gemini',
    generation: 'gemini-3.8',
    id: 'gemini-3.8-flash',
    knowledgeCutoff: '2026-03',
    maxOutput: 65_536,
    pricing: {
      units: [
        { name: 'textInput_cacheRead', rate: 0.075, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3.75, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-02',
    type: 'chat',
  },
];

export const orvadoImageModels: AIImageModelCard[] = [
  {
    description:
      'GPT Image 2.6 Flare via Orvado for fast text-to-image generation and image editing.',
    displayName: 'GPT Image 2.6 Flare',
    enabled: true,
    id: 'gpt-image-2.6-flare',
    parameters: gptImage26Schema,
    pricing: {
      approximatePricePerImage: 0.02,
      units: [{ name: 'imageGeneration', rate: 0.02, strategy: 'fixed', unit: 'image' }],
    },
    releasedAt: '2026-11-04',
    type: 'image',
  },
  {
    description:
      'GPT Image 2.6 Sunburst via Orvado for detailed compositions and precise visual editing.',
    displayName: 'GPT Image 2.6 Sunburst',
    enabled: true,
    id: 'gpt-image-2.6-sunburst',
    parameters: gptImage26Schema,
    pricing: {
      approximatePricePerImage: 0.02,
      units: [{ name: 'imageGeneration', rate: 0.02, strategy: 'fixed', unit: 'image' }],
    },
    releasedAt: '2026-11-04',
    type: 'image',
  },
  {
    description:
      'GPT Image 2.5 Flare via Orvado for everyday high-quality image generation and editing.',
    displayName: 'GPT Image 2.5 Flare',
    enabled: true,
    id: 'gpt-image-2.5-flare',
    parameters: gptImage2Schema,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.1875, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'imageInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'imageOutput', rate: 4.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-08',
    type: 'image',
  },
  {
    description:
      'GPT Image 2.5 Sunburst via Orvado for high-precision image generation and editing.',
    displayName: 'GPT Image 2.5 Sunburst',
    enabled: true,
    id: 'gpt-image-2.5-sunburst',
    parameters: gptImage2Schema,
    pricing: {
      units: [
        { name: 'textInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.1875, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'imageInput', rate: 0.75, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'imageOutput', rate: 4.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2026-09-08',
    type: 'image',
  },
  {
    description:
      'Gemini Nano Banana 3 via Orvado for high-resolution image generation and editing.',
    displayName: 'Nano Banana 3',
    enabled: true,
    id: 'gemini-nano-banana-3',
    parameters: gptImage2Schema,
    pricing: {
      approximatePricePerImage: 0.025,
      units: [{ name: 'imageGeneration', rate: 0.025, strategy: 'fixed', unit: 'image' }],
    },
    type: 'image',
  },
  {
    description:
      'Gemini Nano Banana 2.1 via Orvado for fast multimodal image generation and editing.',
    displayName: 'Nano Banana 2.1',
    enabled: true,
    id: 'gemini-nano-banana-2.1',
    parameters: gptImage2Schema,
    pricing: {
      approximatePricePerImage: 0.02,
      units: [{ name: 'imageGeneration', rate: 0.02, strategy: 'fixed', unit: 'image' }],
    },
    type: 'image',
  },
  {
    description: 'Gemini 3 Pro Image via Orvado for high-fidelity image generation and editing.',
    displayName: 'Gemini 3 Pro Image',
    enabled: true,
    id: 'gemini-3-pro-image',
    parameters: gptImage2Schema,
    pricing: {
      approximatePricePerImage: 0.06,
      units: [{ name: 'imageGeneration', rate: 0.06, strategy: 'fixed', unit: 'image' }],
    },
    type: 'image',
  },
  {
    description:
      'Gemini 3.1 Flash Image (Nano Banana 2) via Orvado for fast image generation and editing.',
    displayName: 'Nano Banana 2',
    enabled: true,
    id: 'gemini-3.1-flash-image',
    parameters: gptImage2Schema,
    pricing: {
      approximatePricePerImage: 0.03,
      units: [{ name: 'imageGeneration', rate: 0.03, strategy: 'fixed', unit: 'image' }],
    },
    releasedAt: '2026-05-28',
    type: 'image',
  },
  {
    description:
      'Gemini 3.1 Flash Lite Image (Nano Banana 2 Lite) via Orvado for high-volume image generation.',
    displayName: 'Nano Banana 2 Lite',
    enabled: true,
    id: 'gemini-3.1-flash-lite-image',
    parameters: gptImage2Schema,
    pricing: {
      approximatePricePerImage: 0.02,
      units: [{ name: 'imageGeneration', rate: 0.02, strategy: 'fixed', unit: 'image' }],
    },
    releasedAt: '2026-06-30',
    type: 'image',
  },
];

export const allModels: AiFullModelCard[] = [...orvadoChatModels, ...orvadoImageModels];

export default allModels;
