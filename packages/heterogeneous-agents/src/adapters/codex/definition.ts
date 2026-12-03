import type { HarnessDefinition } from '../types';

export const codexDefinition = {
  appendsSystemPrompt: true,
  cliDetection: {
    validateKeywords: ['codex'],
  },
  imageInput: true,
  providerBinding: {
    endpointPolicy: 'responses-default',
    protocols: ['openai-responses'],
  },
  serverDefault: {
    ingress: 'openai-responses',
    tokenHeader: 'bearer',
  },
  sessionInitialModel: false,
  type: 'codex',
} as const satisfies HarnessDefinition;
