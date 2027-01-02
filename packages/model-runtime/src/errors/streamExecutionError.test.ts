import { AgentRuntimeErrorType, ChatErrorType } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { normalizeChatMessageError } from './normalizeChatMessageError';
import { createStreamExecutionError } from './streamExecutionError';

describe('createStreamExecutionError', () => {
  // What the browser hands over when `/webapi/chat` rejects a request for a provider without a key.
  const missingKey = {
    body: { errorType: 'InvalidProviderAPIKey', provider: 'lobebase' },
    message: 'LobeBase API key is incorrect or empty',
    type: AgentRuntimeErrorType.InvalidProviderAPIKey,
  };

  it('keeps a failed request classified instead of recording a 500', () => {
    // Regression: the missing-key card never showed, because the code was copied onto the Error as
    // `type`, which the formatter ignores on Error instances.
    const formatted = normalizeChatMessageError(createStreamExecutionError(missingKey));

    expect(formatted.type).toBe(AgentRuntimeErrorType.InvalidProviderAPIKey);
    expect(formatted.type).not.toBe(ChatErrorType.InternalServerError);
    expect(formatted.message).toBe('LobeBase API key is incorrect or empty');
    expect(formatted.body).toMatchObject({ provider: 'lobebase' });
  });

  it('prefixes the message only when asked', () => {
    expect(createStreamExecutionError(missingKey).message).toBe(
      'LobeBase API key is incorrect or empty',
    );
    expect(
      createStreamExecutionError(missingKey, { messagePrefix: 'LLM stream error: ' }).message,
    ).toBe('LLM stream error: LobeBase API key is incorrect or empty');
  });

  it('does not promote provider-vocabulary type values', () => {
    const error = createStreamExecutionError({ message: 'boom', type: 'api_error' });

    expect((error as { errorType?: string }).errorType).toBeUndefined();
  });

  it('preserves numeric ChatErrorType codes such as 403 Forbidden and their body', () => {
    const forbidden = {
      body: {
        message: 'This workspace plan requires Auto or a top-up package.',
        model: 'deepseek-flash',
        plan: 'free',
        provider: 'lobehub',
        tier: 'standard',
      },
      message: 'Forbidden',
      type: ChatErrorType.Forbidden,
    };

    const formatted = normalizeChatMessageError(createStreamExecutionError(forbidden));

    expect(formatted.type).toBe(ChatErrorType.Forbidden);
    expect(formatted.body).toMatchObject({
      model: 'deepseek-flash',
      plan: 'free',
      provider: 'lobehub',
      tier: 'standard',
    });
  });
});
