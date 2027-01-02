// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { LOBE_ERROR_KEY } from '../../core/streams/google';
import { AgentRuntimeErrorType } from '../../types/error';
import { LobeGoogleAI } from './index';

/** What the reader of an answer gets when it fails after its first text. */
const failAfterText = async (error: unknown) => {
  const stream = new LobeGoogleAI({ apiKey: 'test' })['createEnhancedStream'](
    (async function* () {
      yield { text: 'Hello' };
      throw error;
    })(),
    new AbortController().signal,
  );
  const reader = stream.getReader();
  await reader.read();
  return (await reader.read()).value[LOBE_ERROR_KEY];
};

describe('an answer of Gemini that fails half way', () => {
  it.each([
    ['terminated', new TypeError('terminated')],
    ['a reset socket', new TypeError('fetch failed', { cause: new Error('read ECONNRESET') })],
  ])('was interrupted when the connection was lost: %s', async (_, error) => {
    expect(await failAfterText(error)).toEqual({
      body: { message: error.message, provider: 'google' },
      message: error.message,
      name: 'Stream parsing error',
      type: AgentRuntimeErrorType.ProviderStreamInterrupted,
    });
  });

  it.each([
    [AgentRuntimeErrorType.ProviderBizError, 500, 'upstream read ECONNRESET'],
    [
      AgentRuntimeErrorType.ProviderBizError,
      500,
      'The request failed before the response finished',
    ],
    [AgentRuntimeErrorType.QuotaLimitReached, 429, 'other side closed'],
    [AgentRuntimeErrorType.LocationNotSupportError, 400, 'User location is not supported'],
  ])('keeps what the provider itself reports: %s', async (type, code, message) => {
    const said = JSON.stringify({ error: { code, message, status: 'X' } });
    const error = Object.assign(new Error(`got status: X. ${said}`), { name: 'ApiError' });
    expect((await failAfterText(error)).type).toBe(type);
  });
});
