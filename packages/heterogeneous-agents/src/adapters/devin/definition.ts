import type { HarnessDefinition } from '../types';

export const devinDefinition = {
  cliDetection: {
    validateKeywords: ['devin'],
  },
  imageInput: false,
  sessionInitialModel: true,
  type: 'devin',
} as const satisfies HarnessDefinition;
