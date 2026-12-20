import { describe, expect, it } from 'vitest';

import { type AttemptBoundary, classifyFailure } from './modelEvidence';

const boundary: AttemptBoundary = {
  called: true,
  digest: 'test',
  trace: true,
  diagnostics: {},
  output: false,
};

describe('pre-acceptance model errors', () => {
  it.each([
    [429, 'Rate limit reached. The maximum context length is 128K.', 'rate_limited'],
    [413, 'content exceeds maximum length of 100KB', 'request_too_large'],
    [400, 'content exceeds maximum length of 100KB', 'request_too_large'],
    [400, 'max_output_tokens exceeds the maximum number of tokens', 'output_limit'],
    [400, 'Too many images. The maximum context length depends on the model.', 'media_limit'],
    [403, 'Upgrade to enable this maximum context length', 'provider_error'],
    [400, 'Invalid request', 'provider_error'],
    [
      400,
      'This model has a maximum context length of 8000 tokens. Received 9000 input tokens.',
      'context_length_exceeded',
    ],
  ] as const)(
    'classifies %i and %s without confusing independent limits',
    (status, message, errorClass) => {
      expect(classifyFailure(boundary, { status, message })).toEqual({
        disposition: 'rejected',
        errorClass,
      });
      expect(classifyFailure({ ...boundary, output: true }, { status, message }).disposition).toBe(
        'unknown',
      );
    },
  );
});
