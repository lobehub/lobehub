import type { HarnessDefinition } from '../types';

export const droidDefinition = {
  cliDetection: {
    validateHelpArgs: ['exec', '--help'],
    validateHelpKeywords: ['--output-format', 'ACP modes'],
    validatePattern: /^v?\d+\.\d+\.\d+(?:[-+][\dA-Za-z.-]+)?$/,
  },
  imageInput: false,
  serverDefault: {
    ingress: 'anthropic-messages',
    tokenHeader: 'x-api-key',
  },
  sessionInitialModel: true,
  type: 'droid',
} as const satisfies HarnessDefinition;

export const droidAcpDefinition = {
  imageInput: false,
  sessionInitialModel: false,
  type: 'droid-acp',
} as const satisfies HarnessDefinition;
