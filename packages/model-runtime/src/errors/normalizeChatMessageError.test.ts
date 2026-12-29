import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import { mapOpenAICompatibleError } from '../core/openaiCompatible/errors';
import { normalizeChatMessageError } from './normalizeChatMessageError';

describe('normalizeChatMessageError', () => {
  it.each(['ProviderBizError', 'RateLimitExceeded', 'QuotaLimitReached'] as const)(
    'keeps an explicit upstream quota rejection distinct from HTTP 429 for %s',
    (errorType) => {
      const error = {
        error: { error: { code: 'insufficient_user_quota' }, status: 429 },
        errorType,
      };

      expect(normalizeChatMessageError(error).type).toBe('InsufficientQuota');
    },
  );

  it('upgrades a quota message carried by RateLimitExceeded to user-side InsufficientQuota', () => {
    const result = normalizeChatMessageError({
      errorType: 'RateLimitExceeded',
      message: 'You exceeded your current quota, please check your plan and billing details.',
    });
    expect(result).toMatchObject({
      attribution: 'user',
      category: 'quota',
      numericId: 2001,
      type: 'InsufficientQuota',
    });
  });

  it('keeps Google prepayment billing errors on the user-side InsufficientQuota', () => {
    const result = normalizeChatMessageError({
      errorType: 'ProviderBizError',
      message: 'Your prepayment credits are depleted. Please manage your project and billing.',
    });
    expect(result).toMatchObject({
      attribution: 'user',
      category: 'quota',
      numericId: 2001,
      type: 'InsufficientQuota',
    });
  });

  describe('limits of the platform provider', () => {
    // The error a channel throws, with the body Cloud's error hook leaves on it.
    const viaAdapter = (id: string, error: { code?: string; message: string }) =>
      normalizeChatMessageError({
        ...mapOpenAICompatibleError(
          { baseURL: 'https://upstream.example', id, logPrefix: 'test' } as any,
          { baseURL: 'https://upstream.example' } as any,
          new OpenAI.APIError(429, error, error.message, new Headers()),
        ),
        _responseBody: { traceId: 'log_1' },
      });

    it.each([
      { code: 'insufficient_quota', message: 'You exceeded your current quota' },
      { message: 'Your prepayment credits are depleted.' },
    ])(
      'files an exhausted upstream account under the provider, not the user: $message',
      (error) => {
        const ours = viaAdapter('lobehub', error);
        expect(ours).toMatchObject({
          attribution: 'provider',
          countAsFailure: true,
          type: 'InsufficientQuota',
        });
        expect(normalizeChatMessageError(ours)).toMatchObject({
          attribution: 'provider',
          countAsFailure: true,
        });
        expect(viaAdapter('openai', error)).toMatchObject({
          attribution: 'user',
          countAsFailure: false,
          type: 'InsufficientQuota',
        });
      },
    );

    it.each(['lobehub', 'openai'])('files an upstream rate limit under the provider: %s', (id) => {
      expect(viaAdapter(id, { message: 'Too many requests, slow down' })).toMatchObject({
        attribution: 'provider',
        type: 'RateLimitExceeded',
      });
    });

    describe('when the error names the upstream the router reached', () => {
      const quota = 'You exceeded your current quota';

      it.each(['InsufficientQuota', 'ProviderBizError'])(
        'keeps an exhausted account off the user, on every later pass: %s',
        (errorType) => {
          const first = normalizeChatMessageError(
            { error: { message: quota }, errorType, provider: 'azure' },
            { configuredProvider: 'lobehub' },
          );
          const expected = {
            attribution: 'provider',
            body: { configuredProvider: 'lobehub', provider: 'azure' },
            countAsFailure: true,
            type: 'InsufficientQuota',
          };
          expect(first).toMatchObject(expected);
          expect(normalizeChatMessageError(first)).toMatchObject(expected);
        },
      );

      it('keeps a rate limit a rate limit, on every later pass', () => {
        const first = normalizeChatMessageError(
          { error: { message: quota }, errorType: 'QuotaLimitReached', provider: 'google' },
          { configuredProvider: 'lobehub' },
        );
        const expected = { attribution: 'provider', type: 'QuotaLimitReached' };
        expect(first).toMatchObject(expected);
        expect(normalizeChatMessageError(first)).toMatchObject(expected);
      });

      it("leaves a user's own provider on the user", () => {
        const error = { error: { message: quota }, errorType: 'RateLimitExceeded' };
        const result = normalizeChatMessageError(
          { ...error, provider: 'azure' },
          { configuredProvider: 'azure' },
        );
        expect(result).toMatchObject({ attribution: 'user', type: 'InsufficientQuota' });
        expect(result.body).not.toHaveProperty('configuredProvider');
      });
    });

    it.each(['FreePlanLimit', 'SubscriptionPlanLimit', 'InsufficientBudgetForModel'])(
      "leaves the user's own LobeHub allowance on the user: %s",
      (errorType) => {
        expect(normalizeChatMessageError({ errorType, provider: 'lobehub' })).toMatchObject({
          attribution: 'user',
          type: errorType,
        });
      },
    );
  });

  it('keeps an HTTP 429 rate limit without a quota code', () => {
    const error = {
      error: { code: 'rate_limit_exceeded', status: 429 },
      errorType: 'ProviderBizError',
    };

    expect(normalizeChatMessageError(error).type).toBe('RateLimitExceeded');
  });

  it.each([
    { body: { error: { message: 'insufficient quota' } }, type: 'ProviderBizError' },
    { error: { message: 'insufficient quota' }, errorType: 'ProviderBizError' },
    { message: 'insufficient quota' },
    'insufficient quota',
  ])('normalizes equivalent quota errors: %j', (input) => {
    const result = normalizeChatMessageError(input);
    expect(result).toMatchObject({
      attribution: 'user',
      message: 'insufficient quota',
      numericId: 2001,
      retryable: false,
      type: 'InsufficientQuota',
    });
    expect(normalizeChatMessageError(result)).toEqual(result);
  });

  it('preserves a non-enumerable Error message with a known errorType', () => {
    const error = Object.assign(new Error('provider credentials rejected'), {
      errorType: 'InvalidProviderAPIKey',
    });
    expect(normalizeChatMessageError(error)).toMatchObject({
      message: 'provider credentials rejected',
      type: 'InvalidProviderAPIKey',
    });
  });

  it('keeps a known code authoritative over a misleading message', () => {
    expect(
      normalizeChatMessageError({ code: 'PermissionDenied', message: 'insufficient quota' }),
    ).toMatchObject({ type: 'PermissionDenied' });
  });

  it('preserves hetero guide metadata and recovery context', () => {
    const body = {
      agentType: 'claude-code',
      code: 'rate_limit',
      details: { kind: 'usage_limit' },
      message: 'Weekly allowance exhausted',
      rateLimitInfo: { rateLimitType: 'seven_day', resetsAt: 1789826400 },
    };
    expect(normalizeChatMessageError(body)).toMatchObject({ body });
  });

  it('merges upstream status with display context and preserves budget', () => {
    const result = normalizeChatMessageError({
      _responseBody: { error: { message: 'Payment required' } },
      budget: { budgetTypeAtError: 'workspace' },
      error: { status: 402 },
      errorType: 'ProviderBizError',
      provider: 'lobehub',
    });
    expect(result).toMatchObject({
      body: {
        budget: { budgetTypeAtError: 'workspace' },
        error: { message: 'Payment required', status: 402 },
        provider: 'lobehub',
      },
      type: 'InsufficientQuota',
    });
  });

  it('keeps hook display fields when a stream error already carries a provider body', () => {
    const providerBody = { message: 'Provider timed out', provider: 'lobehub' };
    const result = normalizeChatMessageError({
      _responseBody: { traceId: 'trace-1' },
      body: providerBody,
      errorType: 'ProviderBizError',
      message: 'LLM stream error: Provider timed out',
    });

    expect(result.body).toMatchObject({ ...providerBody, traceId: 'trace-1' });
  });

  it('keeps hook display fields on a typed stream error payload', () => {
    const providerBody = { code: 500, message: 'Internal error', provider: 'lobehub' };
    const result = normalizeChatMessageError({
      _responseBody: { traceId: 'trace-1' },
      body: providerBody,
      message: 'Internal error',
      type: 'ProviderBizError',
    });

    expect(result.body).toEqual({ ...providerBody, traceId: 'trace-1' });
    expect(result).not.toHaveProperty('_responseBody');
  });

  it('keeps hook display fields on a plain Error', () => {
    const error = Object.assign(new TypeError('terminated'), {
      _responseBody: { traceId: 'trace-1' },
    });

    expect(normalizeChatMessageError(error)).toMatchObject({
      body: { name: 'TypeError', traceId: 'trace-1' },
      message: 'terminated',
    });
  });

  it('does not infer a provider outage from an unclassified internal 500', () => {
    expect(normalizeChatMessageError(new Error('500 unexpected internal failure'))).toMatchObject({
      type: 500,
    });
  });
});

describe('platform admission 403s', () => {
  const planGate =
    'Model "gemini-4-argon" is available on paid plans only (model tier: pro). Current personal plan: free.';

  it('classifies a plan-tier refusal as a user-side quota state, keeping its type', () => {
    expect(
      normalizeChatMessageError({
        error: { message: 403 },
        errorType: 403,
        message: planGate,
        provider: 'lobehub',
      }),
    ).toMatchObject({
      attribution: 'user',
      category: 'quota',
      code: 'PlanModelNotIncluded',
      countAsFailure: false,
      errorRef: 'C2012',
      message: planGate,
      retryable: false,
      type: 403,
    });
  });

  it('classifies a usage-security refusal by its reason, as stored and as thrown', () => {
    const thrown = {
      _responseBody: { provider: 'lobehub', reason: 'not_onboarded' },
      error: { message: 403 },
      errorType: 403,
      message: 'Request blocked.',
      provider: 'lobehub',
    };
    const stored = {
      body: {
        error: { message: 403 },
        message: 'Request blocked.',
        provider: 'lobehub',
        reason: 'not_onboarded',
      },
      message: 'Request blocked.',
      type: 403,
    };

    for (const error of [thrown, stored])
      expect(normalizeChatMessageError(error)).toMatchObject({
        attribution: 'user',
        category: 'auth',
        code: 'OnboardingRequired',
        countAsFailure: false,
        errorRef: 'C1005',
        type: 403,
      });
  });

  it.each([
    'Model "gpt-6-astra" needs a Plus, Pro or Max subscription. Current personal plan: free.',
    'Model "claude-fable-5-2" is not included in this plan (model tier: ultra). Current plan: plus.',
    'This workspace plan requires Auto or a top-up package.',
    'Uncensored models require a Max plan or a paid Workspace plan.',
  ])('recognises every wording of the plan gate: %s', (message) => {
    expect(normalizeChatMessageError({ message, type: '403' })).toMatchObject({
      category: 'quota',
      code: 'PlanModelNotIncluded',
      type: '403',
    });
  });

  it('gives any other usage-security reason its own code, before the plan tier', () => {
    expect(
      normalizeChatMessageError({
        body: { reason: 'disposable_email', tier: 'pro' },
        message: 'Request blocked.',
        type: 403,
      }),
    ).toMatchObject({ category: 'auth', code: 'UsageSecurityBlocked', errorRef: 'C1004' });
  });

  it('leaves a bare Forbidden that lost its explanation unclassified', () => {
    const normalized = normalizeChatMessageError({
      body: {
        error: { message: 403 },
        message: 'Forbidden',
        model: 'gpt-6-astra',
        provider: 'lobehub',
      },
      message: 'Forbidden',
      type: 403,
    });

    expect(normalized.category).toBeUndefined();
    expect(normalized.attribution).toBeUndefined();
  });

  it('keeps the driver or socket error behind a wrapped failure', () => {
    const socket = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), {
      code: 'ECONNREFUSED',
    });
    const query = normalizeChatMessageError(
      new Error('Failed query: select 1\nparams: ', { cause: socket }),
    );
    expect(query).toMatchObject({
      body: { cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 10.0.0.1:5432' } },
      type: 'DatabasePersistError',
    });
    expect(normalizeChatMessageError(new Error('boom')).body).not.toHaveProperty('cause');
  });

  it('drops a reference that belonged to the type the error had before it was refined', () => {
    const cliError = { errorRef: 'H9002', type: 'HeteroAgentRuntimeError' as const };
    const refined = normalizeChatMessageError({ ...cliError, message: 'Failed query: select 1' });
    expect(refined.type).toBe('DatabasePersistError');
    expect(refined).not.toHaveProperty('errorRef');

    const kept = normalizeChatMessageError({ ...cliError, message: 'boom' });
    expect(kept).toMatchObject({ ...cliError, message: 'boom' });
  });

  it('unwraps OpenRouter metadata.raw and refines oversized file errors to RequestBodyTooLarge', () => {
    const normalized = normalizeChatMessageError({
      body: {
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
      errorType: 'ProviderBizError',
      message: '400 Provider returned error',
      provider: 'lobehub',
    });

    expect(normalized).toMatchObject({
      attribution: 'user',
      countAsFailure: false,
      message: 'The provided file exceeds the maximum supported size limit.',
      type: 'RequestBodyTooLarge',
    });
  });

  it('classifies LobeBase sanitized mid-stream error as ProviderStreamInterrupted', () => {
    const normalized = normalizeChatMessageError({
      errorType: 'ProviderBizError',
      message: 'The request failed before the response finished',
      provider: 'lobehub',
    });

    expect(normalized).toMatchObject({
      attribution: 'provider',
      countAsFailure: false,
      type: 'ProviderStreamInterrupted',
    });
  });
});
