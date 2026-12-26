import { AgentRuntimeErrorType } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { ModelEmptyError } from './modelEmptyCompletion';
import { isOutputLimitReachedWithoutAnswer, ModelOutputLimitError } from './modelOutputLimit';

const blank = { content: '', finishReason: 'max_tokens', imageCount: 0, toolCallCount: 0 };

describe('isOutputLimitReachedWithoutAnswer', () => {
  it.each(['max_tokens', 'MAX_TOKENS', 'length'])('matches a blank turn ended by %s', (reason) => {
    expect(isOutputLimitReachedWithoutAnswer({ ...blank, finishReason: reason })).toBe(true);
  });

  it.each(['end_turn', 'stop', 'refusal', undefined])(
    'ignores a blank turn ended by %s',
    (reason) => {
      expect(isOutputLimitReachedWithoutAnswer({ ...blank, finishReason: reason })).toBe(false);
    },
  );

  it.each([{ content: 'Partial' }, { imageCount: 1 }, { toolCallCount: 1 }])(
    'ignores a truncated turn that still produced %o',
    (output) => {
      expect(isOutputLimitReachedWithoutAnswer({ ...blank, ...output })).toBe(false);
    },
  );
});

describe('ModelOutputLimitError', () => {
  it('has its own type and stays a completion error for existing handlers', () => {
    const error = new ModelOutputLimitError(undefined, { finishReason: 'max_tokens' });

    expect(error).toBeInstanceOf(ModelEmptyError);
    expect(error).toMatchObject({
      diagnostics: { finishReason: 'max_tokens' },
      errorType: AgentRuntimeErrorType.ModelOutputLimitReached,
      name: 'ModelOutputLimitError',
    });
  });
});
