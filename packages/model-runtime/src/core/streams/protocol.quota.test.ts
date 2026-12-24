import { expect, it } from 'vitest';

import { AgentRuntimeErrorType } from '../../types/error';
import {
  convertIterableToStream,
  createFirstErrorHandleTransformer,
  FIRST_CHUNK_ERROR_KEY,
} from './protocol';

it('preserves an SDK iterator quota rejection when the generic handler reports rate limiting', async () => {
  async function* erroringStream() {
    yield 'first';
    throw Object.assign(new Error('Request rejected'), {
      error: { code: 'insufficient_user_quota' },
      status: 429,
    });
  }

  const chunks = await Array.fromAsync(
    convertIterableToStream(erroringStream()).pipeThrough(
      createFirstErrorHandleTransformer(() => AgentRuntimeErrorType.RateLimitExceeded),
    ),
  );

  expect(chunks[1]).toMatchObject({
    [FIRST_CHUNK_ERROR_KEY]: true,
    code: 'insufficient_user_quota',
    errorType: AgentRuntimeErrorType.InsufficientQuota,
  });
});
