import type { HarnessDefinition } from '../types';

export const ampDefinition = {
  cliDetection: {
    validateFlag: '--help',
    validateKeywords: ['Amp CLI'],
    versionFlag: '--version',
  },
  imageInput: true,
  sessionInitialModel: false,
  type: 'amp',
} as const satisfies HarnessDefinition;
