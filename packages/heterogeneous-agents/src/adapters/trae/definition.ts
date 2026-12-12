import type { HarnessDefinition } from '../types';

export const traeDefinition = {
  cliDetection: {
    // The official binary and the unrelated open-source trajectory runner both
    // identify themselves as `trae-cli`. Distinguish them by the ACP runtime
    // LobeHub actually needs rather than by executable name or version banner.
    validateHelpArgs: ['acp', 'serve', '--help'],
    validateHelpKeywords: ['Start the ACP server', '--yolo'],
    validateKeywords: ['trae', 'traecode'],
    validatePattern: /^v?\d+\.\d+\.\d+(?:[-+][\dA-Za-z.-]+)?$/,
  },
  imageInput: false,
  providerBinding: {
    endpointPolicy: 'responses-default',
    protocols: ['openai-responses'],
  },
  serverDefault: {
    ingress: 'openai-responses',
    tokenHeader: 'bearer',
  },
  sessionInitialModel: true,
  type: 'trae',
} as const satisfies HarnessDefinition;
