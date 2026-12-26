import type { AIDecisionModelCard } from '../types/aiModel';

export const typeSafeModels: AIDecisionModelCard[] = [
  {
    contextWindowTokens: 65_536,
    description:
      'TypeSafe Jev 1.16 is the first LTSafe long-term support System One decision model, returning calibrated probabilities for typed questions instead of generated prose.',
    displayName: 'Jev 1.16',
    enabled: true,
    family: 'jev',
    generation: 'jev-1.16',
    id: 'jev-1.16.0',
    isOfficial: true,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.042, strategy: 'fixed', unit: 'millionTokens' }],
    },
    releasedAt: '2026-12-16',
    type: 'decision',
  },
  {
    contextWindowTokens: 65_536,
    description:
      'TypeSafe Jev is a System One decision model that returns calibrated probabilities for typed questions instead of generated prose.',
    displayName: 'Jev 1.14',
    enabled: true,
    family: 'jev',
    generation: 'jev-1.14',
    id: 'jev-1.14.0',
    isOfficial: true,
    pricing: {
      currency: 'USD',
      units: [{ name: 'textInput', rate: 0.042, strategy: 'fixed', unit: 'millionTokens' }],
    },
    releasedAt: '2026-10-14',
    type: 'decision',
  },
];
