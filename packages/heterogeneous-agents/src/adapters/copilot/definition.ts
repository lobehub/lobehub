import type { HarnessDefinition } from '../types';

export const copilotDefinition = {
  cliDetection: {
    validateHelpKeywords: ['--acp'],
    validateKeywords: ['github copilot cli', 'copilot'],
    validatePattern: /^v?\d+\.\d+\.\d+(?:[-+][\dA-Za-z.-]+)?$/,
  },
  imageInput: true,
  sessionInitialModel: true,
  type: 'copilot',
} as const satisfies HarnessDefinition;
