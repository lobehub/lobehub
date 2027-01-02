import type { HarnessDefinition } from '../types';

export const claudeCodeDefinition = {
  appendsSystemPrompt: true,
  cliDetection: {
    validateKeywords: ['claude code'],
  },
  imageInput: true,
  providerBinding: {
    endpointPolicy: 'responses-default',
    protocols: ['anthropic-messages'],
  },
  serverDefault: {
    ingress: 'anthropic-messages',
    tokenHeader: 'bearer',
  },
  sessionInitialModel: false,
  steer: 'supported',
  type: 'claude-code',
} as const satisfies HarnessDefinition;

export const claudeCodeSdkDefinition = {
  imageInput: false,
  sessionInitialModel: false,
  type: 'claude-code-sdk',
} as const satisfies HarnessDefinition;
