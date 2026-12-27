import type { HarnessDefinition } from '../types';

export const cursorDefinition = {
  cliDetection: {
    validateFlag: '--help',
    validateHelpArgs: ['acp', '--help'],
    validateHelpKeywords: ['agent acp'],
    // Help names the program as it was invoked: `agent` or its `cursor-agent` alias.
    validatePattern: /^Usage: (?:cursor-)?agent[\s\S]*Cursor Agent/im,
    versionFlag: '--version',
  },
  imageInput: false,
  sessionInitialModel: false,
  type: 'cursor',
} as const satisfies HarnessDefinition;

export const cursorAcpDefinition = {
  imageInput: false,
  sessionInitialModel: false,
  type: 'cursor-acp',
} as const satisfies HarnessDefinition;
