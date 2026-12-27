import { AgentRuntimeErrorType } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { classifyLLMError } from './llmErrorClassification';

describe('classifyLLMError with the real error spec table', () => {
  it('stops instead of retrying an oversized input file', () => {
    expect(
      classifyLLMError({
        errorType: AgentRuntimeErrorType.InputFileTooLarge,
        message: 'Remote binary exceeds the 20971520-byte download limit',
      }).kind,
    ).toBe('stop');
  });
});
