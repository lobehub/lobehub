import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { ErrorClassifier } from '../../errors/classifier';
import { refineErrorCode } from '../../errors/refine';
import { AgentRuntimeErrorType } from '../../types/error';
import { RemoteBinaryTooLargeError } from '../../utils/readBlobWithLimit';
import { mapOpenAICompatibleError } from './errors';

const runtime = {
  baseURL: 'https://api.example.com/v1',
  id: 'groq',
  logPrefix: 'lobe-model-runtime:test',
} as any;

describe('mapOpenAICompatibleError', () => {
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

  it('maps the New API insufficient_user_quota 403 code to InsufficientQuota', () => {
    // A flat body puts the code at errorResult.code, the branch the switch covers.
    const apiError = new OpenAI.APIError(
      403,
      {
        code: 'insufficient_user_quota',
        message: 'Insufficient user quota, remaining quota: ＄-1.234567',
        type: 'new_api_error',
      },
      'Insufficient user quota, remaining quota: ＄-1.234567',
      new Headers(),
    );

    const payload = mapOpenAICompatibleError(
      { ...runtime, id: 'newapi' },
      { baseURL: 'https://api.example.com/v1' } as any,
      apiError,
    );

    expect(payload).toMatchObject({
      errorType: AgentRuntimeErrorType.InsufficientQuota,
      provider: 'newapi',
    });
  });

  it('maps a 403 quota message that no code covers to InsufficientQuota', () => {
    // New API wraps the message under `error`; only the wording carries the quota signal.
    const apiError = new OpenAI.APIError(
      403,
      {
        error: {
          message: 'Not enough quota to pre-consume for this request: 0.1 remaining, 1.5 required',
          type: 'new_api_error',
        },
      },
      'Not enough quota to pre-consume for this request: 0.1 remaining, 1.5 required',
      new Headers(),
    );

    const payload = mapOpenAICompatibleError(
      { ...runtime, id: 'newapi' },
      { baseURL: 'https://api.example.com/v1' } as any,
      apiError,
    );

    expect(payload).toMatchObject({ errorType: AgentRuntimeErrorType.InsufficientQuota });
  });
});

describe('New API English quota wording', () => {
  it.each([
    'Insufficient user quota, remaining quota: ＄-1.234567',
    'Not enough quota to pre-consume for this request: 0.1 remaining, 1.5 required',
    'insufficient_user_quota',
  ])('recognizes %j as insufficient quota', (message) => {
    expect(ErrorClassifier.isInsufficientQuota(message)).toBe(true);
  });

  it('recognizes a ProviderBizError 403 carrying a New API quota message', () => {
    expect(
      refineErrorCode({
        errorType: AgentRuntimeErrorType.ProviderBizError,
        httpStatus: 403,
        message: 'Insufficient user quota, remaining quota: ＄-1.234567',
      }),
    ).toBe(AgentRuntimeErrorType.InsufficientQuota);
  });

  it('still buckets a 403 with no recognizable message as UpstreamHttpError', () => {
    expect(
      refineErrorCode({
        errorType: AgentRuntimeErrorType.ProviderBizError,
        httpStatus: 403,
        message: 'Forbidden',
      }),
    ).toBe(AgentRuntimeErrorType.UpstreamHttpError);
  });
});
