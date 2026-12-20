import { describe, expect, it } from 'vitest';

import { type AttemptBoundary, classifyFailure, evidenceFor } from './modelEvidence';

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
      expect(classifyFailure(boundary, { status, message })).toMatchObject({
        disposition: 'rejected',
        errorClass,
      });
      expect(classifyFailure({ ...boundary, output: true }, { status, message }).disposition).toBe(
        'unknown',
      );
    },
  );

  it.each([
    [
      'This model has a maximum context length of 8000 tokens. Received 9000 input tokens.',
      'context',
      8000,
      9000,
    ],
    [
      'Maximum context length is 8192 tokens. You requested 9200 tokens (9000 in messages, 200 in completion).',
      'context',
      8192,
      9000,
    ],
    ['prompt is too long: 100002 tokens > 100000 maximum', 'input', 100000, 100002],
    ['Maximum context length is 8,192 tokens (12,345 in messages).', 'context', 8192, 12345],
  ] as const)(
    'extracts only named prompt limits and no provider prose',
    (message, scope, limit, input) => {
      const sent = { ...boundary, trace: false };
      const error = { status: 400, code: 'context_length_exceeded', message };
      const mapping = evidenceFor(sent, classifyFailure(sent, error)).mappingJson;
      expect(JSON.parse(mapping).overflow).toEqual({ scope, input, limit });
      expect(mapping).not.toContain(message);
      for (const bad of [
        { ...error, status: 429 },
        { ...error, message: 'maximum context length is 10 tokens. Requested 75 tokens.' },
        { ...error, message: 'prompt is too long: 99999999999999999999 tokens > 80 maximum' },
        { ...error, message: 'Maximum context length is 8 tokens (9.99 in messages).' },
      ]) {
        expect(classifyFailure(sent, bad).overflow).toBeUndefined();
      }
      expect(classifyFailure({ ...sent, output: true }, error).overflow).toBeUndefined();
    },
  );
});
