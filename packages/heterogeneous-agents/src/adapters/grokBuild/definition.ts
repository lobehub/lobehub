import type { HarnessDefinition } from '../types';

export const grokBuildDefinition = {
  cliDetection: {
    validateHelpArgs: ['agent', '--help'],
    validateHelpKeywords: ['agent', 'stdio'],
    validateKeywords: ['grok'],
    validatePattern:
      /^grok\s+v?\d+\.\d+\.\d+(?:[-+][\dA-Z.-]+)?(?:\s+\([^)]+\))?(?:\s+\[[^\]]+\])?$/i,
  },
  imageInput: true,
  providerBinding: {
    endpointPolicy: 'required',
    protocols: ['openai-responses', 'openai-chat-completions', 'anthropic-messages'],
  },
  serverDefault: {
    ingress: 'openai-responses',
    tokenHeader: 'bearer',
  },
  sessionInitialModel: false,
  type: 'grok-build',
} as const satisfies HarnessDefinition;
