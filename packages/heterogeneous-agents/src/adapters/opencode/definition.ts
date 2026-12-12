import type { HarnessDefinition } from '../types';

export const openCodeDefinition = {
  cliDetection: {
    // OpenCode 1.x prints a bare version (`1.18.3`); 2.x prefixes the product
    // name (`opencode v2.2.6`).
    validatePattern: /^(?:opencode\s+)?v?\d+\.\d+\.\d+(?:[-+][\dA-Za-z.-]+)?$/i,
  },
  imageInput: true,
  serverDefault: {
    ingress: 'openai-responses',
    tokenHeader: 'bearer',
  },
  sessionInitialModel: false,
  type: 'opencode',
} as const satisfies HarnessDefinition;
