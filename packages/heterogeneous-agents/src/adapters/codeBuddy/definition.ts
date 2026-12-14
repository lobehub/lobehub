import type { HarnessDefinition } from '../types';

export const codeBuddyDefinition = {
  cliDetection: {
    // CodeBuddy prints a bare semantic version for `--version`.
    validatePattern: /^v?\d+\.\d+\.\d+(?:[-+][\dA-Za-z.-]+)?$/,
  },
  imageInput: true,
  sessionInitialModel: false,
  type: 'codebuddy',
} as const satisfies HarnessDefinition;
