import type { HarnessDefinition } from '../types';

export const qoderDefinition = {
  cliDetection: {
    // Qoder prints a bare semantic version for `--version`.
    validatePattern: /^v?\d+\.\d+\.\d+(?:[-+][\dA-Za-z.-]+)?$/,
  },
  imageInput: true,
  sessionInitialModel: false,
  type: 'qoder',
} as const satisfies HarnessDefinition;
