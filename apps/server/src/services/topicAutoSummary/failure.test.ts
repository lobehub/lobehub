import { StructuredOutputError } from '@lobechat/model-runtime';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { OAuthRefreshError } from '@/server/services/oauthDeviceFlow';

import { classifyTopicSummaryFailure } from './failure';

const apiError = (status: number, message?: string) =>
  OpenAI.APIError.generate(status, undefined, message, new Headers());

describe('classifyTopicSummaryFailure', () => {
  it.each([
    ['InvalidProviderAPIKey'],
    ['InsufficientQuota'],
    ['ModelNotFound'],
    ['InsufficientBudgetForModel'],
  ])('settles a %s rejection from the user settings', (errorType) => {
    expect(classifyTopicSummaryFailure({ errorType, provider: 'deepseek' })).toMatchObject({
      errorType,
      retryable: false,
    });
  });

  // A provider's content-safety filter answers 403, but the normalized runtime
  // error keeps only the type: no status survives to say it is final.
  it('settles a content moderation rejection that carries no status', () => {
    expect(
      classifyTopicSummaryFailure({
        error: { message: 'content rejected by the safety filter' },
        errorType: 'ContentModeration',
        provider: 'lobehub',
      }),
    ).toMatchObject({ errorType: 'ContentModeration', retryable: false, status: undefined });
  });

  // The messages production logged for these calls.
  it.each([
    [400, undefined, '400 status code (no body)'],
    [403, '会员额度当前不可用', '403 会员额度当前不可用'],
    [410, undefined, '410 status code (no body)'],
  ])('settles a raw provider %i', (status, detail, message) => {
    expect(classifyTopicSummaryFailure(apiError(status, detail))).toEqual({
      errorType: `HTTP_${status}`,
      message,
      retryable: false,
      status,
    });
  });

  it('settles a 4xx nested in a normalized runtime error', () => {
    expect(
      classifyTopicSummaryFailure({
        error: { error: { message: 'bad request' }, status: 400 },
        errorType: 'ProviderBizError',
      }),
    ).toMatchObject({ errorType: 'ProviderBizError', retryable: false, status: 400 });
  });

  it('settles a rejected OAuth token refresh', () => {
    const error = new OAuthRefreshError('Failed to refresh access token: 401', 401);

    expect(classifyTopicSummaryFailure(error)).toMatchObject({
      errorType: 'HTTP_401',
      retryable: false,
      status: 401,
    });
  });

  it.each(['invalid JSON response text', 'missing JSON response text'])(
    'settles a structured output with %s',
    (reason) => {
      expect(classifyTopicSummaryFailure(new StructuredOutputError(reason))).toMatchObject({
        errorType: 'StructuredOutputError',
        message: `Invalid structured output: ${reason}`,
        retryable: false,
      });
    },
  );

  it('settles a provider Request blocked refusal that carries no status or known error type', () => {
    expect(
      classifyTopicSummaryFailure({ errorType: 'UnknownError', message: 'Request blocked.' }),
    ).toEqual({
      errorType: 'RequestBlocked',
      message: 'Request blocked.',
      retryable: false,
      status: undefined,
    });
  });

  it.each([408, 409, 429, 500, 502, 503])('retries a raw provider %i', (status) => {
    expect(classifyTopicSummaryFailure(apiError(status))).toMatchObject({
      errorType: `HTTP_${status}`,
      retryable: true,
      status,
    });
  });

  it('retries a request timeout', () => {
    const error = new OpenAI.APIConnectionTimeoutError();

    expect(classifyTopicSummaryFailure(error)).toEqual({
      errorType: 'APIConnectionTimeoutError',
      message: 'Request timed out.',
      retryable: true,
      status: undefined,
    });
  });

  it.each(['ProviderNetworkError', 'RateLimitExceeded'])('retries a %s', (errorType) => {
    expect(classifyTopicSummaryFailure({ errorType })).toMatchObject({
      errorType,
      retryable: true,
    });
  });

  it('keeps unknown failures retryable so our own bugs stay visible', () => {
    expect(classifyTopicSummaryFailure(new Error('provider down'))).toMatchObject({
      errorType: 'Error',
      retryable: true,
    });
    expect(classifyTopicSummaryFailure({ errorType: 'InvalidRequestFormat' })).toMatchObject({
      errorType: 'InvalidRequestFormat',
      retryable: true,
    });
    expect(classifyTopicSummaryFailure(undefined)).toMatchObject({
      errorType: 'UnknownError',
      retryable: true,
    });
  });

  it('truncates long provider messages', () => {
    const failure = classifyTopicSummaryFailure(apiError(400, 'x'.repeat(1000)));

    expect(failure.message).toHaveLength(301);
    expect(failure.message?.endsWith('…')).toBe(true);
  });
});
