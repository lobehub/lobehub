import type { HarnessDefinition } from '../types';

export const piDefinition = {
  cliDetection: {
    // Pi prints a bare semantic version for `--version`.
    validatePattern: /^v?\d+\.\d+\.\d+(?:[-+][\dA-Za-z.-]+)?$/,
  },
  imageInput: true,
  providerBinding: {
    endpointPolicy: 'required',
    protocols: [
      'openai-responses',
      'openai-chat-completions',
      'anthropic-messages',
      'google-generative-ai',
    ],
  },
  serverDefault: {
    ingress: 'openai-responses',
    tokenHeader: 'bearer',
  },
  sessionInitialModel: false,
  type: 'pi',
} as const satisfies HarnessDefinition;
