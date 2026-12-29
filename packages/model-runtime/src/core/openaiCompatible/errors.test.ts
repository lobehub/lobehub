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

  it('unwraps OpenRouter metadata.raw JSON and maps oversized file errors to RequestBodyTooLarge', () => {
    const openrouterRuntime = {
      baseURL: 'https://openrouter.ai/api/v1',
      id: 'openrouter',
      logPrefix: 'lobe-model-runtime:openrouter',
    } as any;
    const error = new OpenAI.APIError(
      400,
      {
        code: 400,
        message: 'Provider returned error',
        metadata: {
          provider_name: 'Google',
          raw: JSON.stringify({
            error: {
              code: 400,
              message: 'The provided file exceeds the maximum supported size limit.',
              status: 'INVALID_ARGUMENT',
            },
          }),
        },
      },
      '400 Provider returned error',
      new Headers(),
    );

    const payload = mapOpenAICompatibleError(
      openrouterRuntime,
      { baseURL: openrouterRuntime.baseURL, provider: openrouterRuntime.id },
      error,
    );

    expect(payload).toMatchObject({
      error: expect.objectContaining({
        message: 'The provided file exceeds the maximum supported size limit.',
        metadata: expect.objectContaining({ provider_name: 'Google' }),
      }),
      errorType: AgentRuntimeErrorType.RequestBodyTooLarge,
      message: 'The provided file exceeds the maximum supported size limit.',
      provider: 'openrouter',
    });
  });

  it('unwraps plain-text OpenRouter metadata.raw when outer message is generic', () => {
    const openrouterRuntime = {
      baseURL: 'https://openrouter.ai/api/v1',
      id: 'openrouter',
      logPrefix: 'lobe-model-runtime:openrouter',
    } as any;
    const error = new OpenAI.APIError(
      400,
      {
        code: 400,
        message: 'Provider returned error',
        metadata: {
          raw: 'The provided file exceeds the maximum supported size limit',
        },
      },
      '400 Provider returned error',
      new Headers(),
    );

    const payload = mapOpenAICompatibleError(
      openrouterRuntime,
      { baseURL: openrouterRuntime.baseURL, provider: openrouterRuntime.id },
      error,
    );

    expect(payload).toMatchObject({
      errorType: AgentRuntimeErrorType.RequestBodyTooLarge,
      message: 'The provided file exceeds the maximum supported size limit',
    });
  });
});
