import { describe, expect, it } from 'vitest';

import {
  normalizeHeterogeneousMessageError,
  readHeterogeneousErrorContext,
  toHeterogeneousRunError,
} from './messageError';

describe('heterogeneous message errors', () => {
  it('recovers a flattened weekly limit for local and remote callers', () => {
    const result = normalizeHeterogeneousMessageError(
      {
        type: 'AgentRuntimeError',
        message: "You've hit your weekly limit · resets 10pm (Asia/Shanghai)",
      },
      'claude-code',
    );
    expect(result).toMatchObject({
      errorRef: 'H2001',
      attribution: 'user',
      retryable: false,
      type: 'HeteroAgentRuntimeError',
      body: { agentType: 'claude-code', code: 'rate_limit', details: { kind: 'usage_limit' } },
    });
    expect(normalizeHeterogeneousMessageError(result)).toEqual(result);
  });
  it('recovers a Kimi Code quota rejection the CLI printed as a bare message', () => {
    const result = normalizeHeterogeneousMessageError(
      {
        type: 'AgentRuntimeError',
        message:
          "error: failed to run prompt: provider.auth_error: 403 You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends.",
      },
      'kimi-code',
    );
    expect(result).toMatchObject({
      errorRef: 'H2001',
      countAsFailure: false,
      body: {
        agentType: 'kimi-code',
        code: 'rate_limit',
        details: { kind: 'usage_limit' },
        rateLimitInfo: { rateLimitType: 'seven_day', status: 'rejected' },
      },
    });
    expect(readHeterogeneousErrorContext(result)).toEqual({
      agentType: 'kimi-code',
      kind: 'usage_limit',
      rateLimitType: 'seven_day',
    });
  });
  it('does not classify temporary throttling as exhausted quota', () => {
    const error = {
      type: 'AgentRuntimeError' as const,
      message: 'Server is temporarily limiting requests (not your usage limit)',
    };
    const result = normalizeHeterogeneousMessageError(error, 'claude-code');
    expect(result).toMatchObject({ errorRef: 'H9002', type: 'HeteroAgentRuntimeError' });
    expect(result.body).toBeUndefined();
    expect(readHeterogeneousErrorContext(result)).toBeUndefined();
    expect(normalizeHeterogeneousMessageError(result)).toEqual(result);
  });
  it('leaves errors that did not come from a CLI run alone', () => {
    const runtimeError = { type: 'AgentRuntimeError' as const, message: 'boom' };
    expect(normalizeHeterogeneousMessageError(runtimeError)).toBe(runtimeError);
    const providerError = { type: 'ExceededContextWindow' as const, message: 'too long' };
    expect(normalizeHeterogeneousMessageError(providerError, 'codex')).toBe(providerError);
    expect(toHeterogeneousRunError(providerError, 'codex')).toBe(providerError);
  });
  it('retypes a failure whose writer knows it came from a CLI run', () => {
    expect(toHeterogeneousRunError({ type: 'AgentRuntimeError', message: 'boom' })).toMatchObject({
      errorRef: 'H9002',
      isFallback: true,
      message: 'boom',
      type: 'HeteroAgentRuntimeError',
    });
  });
  it('projects only safe quota context and rejects an allowed window', () => {
    const error = {
      type: 'AgentRuntimeError' as const,
      body: {
        agentType: 'claude-code',
        code: 'rate_limit',
        details: { kind: 'usage_limit' },
        stderr: '/private/key secret',
        rateLimitInfo: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1789826400 },
      },
    };
    expect(readHeterogeneousErrorContext(error)).toEqual({
      agentType: 'claude-code',
      kind: 'usage_limit',
      rateLimitType: 'seven_day',
      resetsAt: 1789826400,
    });
    error.body.rateLimitInfo.status = 'allowed';
    expect(readHeterogeneousErrorContext(error)).toEqual({
      agentType: 'claude-code',
      kind: 'usage_limit',
    });
  });
  it('does not attach a quota reset to network failures or credits', () => {
    for (const kind of ['network_drop', 'credit_limit']) {
      const result = readHeterogeneousErrorContext({
        type: 'AgentRuntimeError',
        body: {
          agentType: 'claude-code',
          details: { kind },
          rateLimitInfo: { status: 'rejected', resetsAt: 1789826400 },
        },
      });
      expect(result).toEqual({ agentType: 'claude-code', kind });
    }
  });

  it('recovers Antigravity relay 5-hour and weekly quota errors with ISO reset timestamps', () => {
    const result = normalizeHeterogeneousMessageError(
      {
        message: "You've hit your 5-hour limit · resets 2026-12-26T20:00:00Z",
        type: 'AgentRuntimeError',
      },
      'antigravity',
    );
    expect(result).toMatchObject({
      body: {
        agentType: 'antigravity',
        code: 'rate_limit',
        details: { kind: 'usage_limit' },
        rateLimitInfo: {
          rateLimitType: 'five_hour',
          resetsAt: Math.floor(Date.parse('2026-12-26T20:00:00Z') / 1000),
          status: 'rejected',
        },
      },
      errorRef: 'H2001',
    });
  });
});
