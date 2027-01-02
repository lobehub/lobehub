import type { HarnessDefinition } from '../types';

export const antigravityDefinition = {
  cliDetection: {
    // `agy --help` lists the ACP server from 1.5.6, the release that steers a
    // running turn when another prompt arrives.
    validateHelpKeywords: ['Agent Client Protocol'],
    validatePattern:
      /^(?:(?:agy|antigravity(?: cli)?) (?:version )?)?v?\d+\.\d+\.\d+(?:-[\dA-Z.-]+)?(?:\+[\dA-Z.-]+)?$/i,
  },
  imageInput: true,
  sessionInitialModel: false,
  steer: 'supported',
  type: 'antigravity',
} as const satisfies HarnessDefinition;
