import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { AgentRuntimeErrorType } from '../../types/error';
import { RemoteBinaryTooLargeError } from '../../utils/readBlobWithLimit';
import { mapOpenAICompatibleError } from './errors';

const runtime = {
  baseURL: 'https://api.example.com/v1',
  id: 'groq',
  logPrefix: 'lobe-model-runtime:test',
} as any;

describe('mapOpenAICompatibleError', () => {
  it('preserves an explicit quota error on an HTTP 429 response', () => {
    const error = new OpenAI.APIError(
      429,
      { code: 'insufficient_user_quota', message: 'Request rejected' },
      undefined,
      new Headers(),
    );

    expect(
      mapOpenAICompatibleError(runtime, { baseURL: runtime.baseURL, provider: runtime.id }, error),
    ).toMatchObject({
      errorType: AgentRuntimeErrorType.InsufficientQuota,
    });
  });

  it('maps an oversized remote attachment to a terminal InputFileTooLarge error', () => {
    const payload = mapOpenAICompatibleError(
      runtime,
      { baseURL: 'https://api.example.com/v1' } as any,
      new RemoteBinaryTooLargeError(20 * 1024 * 1024),
    );

    expect(payload).toMatchObject({
      error: { maxBytes: 20 * 1024 * 1024, type: 'input_file_too_large' },
      errorType: AgentRuntimeErrorType.InputFileTooLarge,
      provider: 'groq',
    });
  });

  it.each([
    'Insufficient user quota, remaining quota: ＄-1.234567 (request id: 20260101000000000000000000000000)',
    'Not enough quota to pre-consume for this request: ＄0.500000 remaining, ＄0.750000 required',
  ])('classifies a relay 403 quota error as insufficient quota: %s', (message) => {
    const error = OpenAI.APIError.generate(
      403,
      { error: { code: 'insufficient_user_quota', message, type: 'new_api_error' } },
      undefined,
      new Headers(),
    );

    expect(
      mapOpenAICompatibleError(runtime, { baseURL: 'https://api.example.com/v1' } as any, error),
    ).toMatchObject({
      error: { code: 'insufficient_user_quota', message },
      errorType: AgentRuntimeErrorType.InsufficientQuota,
      provider: 'groq',
    });
  });
});
