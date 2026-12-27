import type { HarnessDefinition } from '../types';

export const kimiCodeDefinition = {
  cliDetection: {
    validateHelpKeywords: ['--prompt', '--output-format'],
    validatePattern: /^v?\d+\.\d+\.\d+(?:[-+][\dA-Za-z.-]+)?$/,
  },
  imageInput: true,
  providerBinding: {
    endpointPolicy: 'first-party-default',
    protocols: ['anthropic-messages', 'openai-chat-completions'],
  },
  serverDefault: {
    ingress: 'anthropic-messages',
    tokenHeader: 'x-api-key',
  },
  sessionInitialModel: false,
  type: 'kimi-code',
} as const satisfies HarnessDefinition;
