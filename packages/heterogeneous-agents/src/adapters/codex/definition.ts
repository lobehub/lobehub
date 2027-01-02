import type { HarnessDefinition } from '../types';

export const codexDefinition = {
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
  steer: 'runtime',
  type: 'codex',
} as const satisfies HarnessDefinition;
