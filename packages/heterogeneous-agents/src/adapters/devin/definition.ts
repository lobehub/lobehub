import type { HarnessDefinition } from '../types';

export const devinDefinition = {
  cliDetection: {
    validateKeywords: ['devin'],
  },
  imageInput: false,
  sessionInitialModel: true,
  steer: 'runtime',
  type: 'devin',
} as const satisfies HarnessDefinition;
