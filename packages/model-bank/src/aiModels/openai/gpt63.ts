import type { AIChatModelCard } from '../../types/aiModel';

export const openaiGpt63ChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      search: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 1_050_000,
    description:
      'GPT-6.3 Astra is a flagship reasoning model for complex coding, visual design, and research. It follows project conventions, checks its own work, and tries a different approach when a check fails.',
    displayName: 'GPT-6.3 Astra',
    enabled: true,
    family: 'gpt',
    generation: 'gpt-6.3',
    id: 'gpt-6.3-astra',
    isOfficial: true,
    knowledgeCutoff: '2026-05',
    maxOutput: 128_000,
    /** @see https://developers.openai.com/api/docs/models/gpt-6.3-astra */
    pricing: {
      units: [
        {
          name: 'textInput',
          strategy: 'tiered',
          tiers: [
            { rate: 8, upTo: 272_000 },
            { rate: 16, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheRead',
          strategy: 'tiered',
          tiers: [
            { rate: 0.4, upTo: 272_000 },
            { rate: 0.8, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textInput_cacheWrite',
          strategy: 'tiered',
          tiers: [
            { rate: 10, upTo: 272_000 },
            { rate: 20, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [
            { rate: 40, upTo: 272_000 },
            { rate: 60, upTo: 'infinity' },
          ],
          unit: 'millionTokens',
        },
      ],
    },
    releasedAt: '2026-12-11',
    settings: {
      extendParams: ['textVerbosity', 'preserveThinking'],
      reasoningEffort: { default: 'medium', levels: ['low', 'medium', 'high', 'xhigh', 'max'] },
      searchImpl: 'params',
    },
    type: 'chat',
  },
];
