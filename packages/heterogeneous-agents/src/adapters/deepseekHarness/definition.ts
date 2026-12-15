import type { HarnessDefinition } from '../types';

export const deepseekHarnessDefinition = {
  imageInput: false,
  sessionInitialModel: true,
  type: 'deepseek-harness',
} as const satisfies HarnessDefinition;
