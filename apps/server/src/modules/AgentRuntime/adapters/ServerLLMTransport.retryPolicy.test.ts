// @vitest-environment node
import { createStreamExecutionError } from '@lobechat/model-runtime/errors';
import { AgentRuntimeErrorType } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import type { RuntimeExecutorContext } from '../context';
import { ServerLLMTransport } from './ServerLLMTransport';

describe('ServerLLMTransport.retryPolicy · ProviderStreamInterrupted on lobehub', () => {
  const createPolicy = () =>
    new ServerLLMTransport({
      operationId: 'op-1',
      stepIndex: 0,
    } as RuntimeExecutorContext).retryPolicy;

  it('grants a bounded retry budget of 2 for ProviderStreamInterrupted on lobehub', () => {
    const policy = createPolicy();
    const fromStreamExecution = createStreamExecutionError({
      body: { causeMessage: 'other side closed', causeName: 'SocketError', message: 'terminated' },
      message: 'terminated',
      type: AgentRuntimeErrorType.ProviderStreamInterrupted,
    });
    const plainErrorType = {
      errorType: AgentRuntimeErrorType.ProviderStreamInterrupted,
      message: 'terminated',
    };
    const plainType = {
      message: 'Stream ended unexpectedly',
      type: AgentRuntimeErrorType.ProviderStreamInterrupted,
    };

    for (const error of [fromStreamExecution, plainErrorType, plainType]) {
      expect(policy.classifyError(error).kind).toBe('retry');
      expect(policy.resolveRetryBudget('lobehub', error)).toBe(2);
    }
    expect(policy.maxAttempts('lobehub')).toBeGreaterThanOrEqual(3);
  });

  it('keeps lobehub no-retry for other retryable errors and non-retryable errorType precedence', () => {
    const policy = createPolicy();

    expect(
      policy.resolveRetryBudget('lobehub', {
        errorType: AgentRuntimeErrorType.RateLimitExceeded,
        message: 'Too many requests',
      }),
    ).toBe(0);
    expect(
      policy.resolveRetryBudget('lobehub', {
        errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
        message: 'Unauthorized',
        type: AgentRuntimeErrorType.ProviderStreamInterrupted,
      }),
    ).toBe(0);
  });

  it('preserves the default retry budget for third-party providers', () => {
    const policy = createPolicy();

    expect(
      policy.resolveRetryBudget('openai', {
        errorType: AgentRuntimeErrorType.ProviderStreamInterrupted,
        message: 'terminated',
      }),
    ).toBe(5);
  });
});
