// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { normalizeHeterogeneousFinishError } from '..';

describe('normalizeHeterogeneousFinishError', () => {
  it('enriches a flattened weekly limit with the stable quota fields', () => {
    expect(
      normalizeHeterogeneousFinishError('claude-code', {
        message: "You've hit your weekly limit · resets 10pm (Asia/Shanghai)",
        type: 'AgentRuntimeError',
      }),
    ).toMatchObject({
      errorRef: 'H2001',
      attribution: 'user',
      retryable: false,
      body: { agentType: 'claude-code', code: 'rate_limit', details: { kind: 'usage_limit' } },
    });
  });

  it('turns a Kimi Code quota exit into the rate-limit guide instead of a JSON card', () => {
    // Verbatim stderr from a real run: Kimi Code reports a spent weekly
    // window through `provider.auth_error`, and used to land as the generic
    // AgentRuntimeError catch-all with no reset / schedule / transfer action.
    expect(
      normalizeHeterogeneousFinishError('kimi-code', {
        message:
          "error: failed to run prompt: provider.auth_error: 403 You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends. To continue now, purchase extra usage or upgrade your plan: https://www.kimi.com/membership/subscription?tab=quota",
        type: 'AgentRuntimeError',
      }),
    ).toMatchObject({
      attribution: 'user',
      category: 'quota',
      countAsFailure: false,
      errorRef: 'H2001',
      body: {
        agentType: 'kimi-code',
        code: 'rate_limit',
        details: { kind: 'usage_limit' },
        rateLimitInfo: { rateLimitType: 'seven_day', status: 'rejected' },
      },
    });
  });

  it('classifies a flattened Claude Code login failure for the frontend status guide', () => {
    expect(
      normalizeHeterogeneousFinishError('claude-code', {
        message: 'Not logged in · Please run /login',
        type: 'AgentRuntimeError',
      }),
    ).toMatchObject({
      body: {
        agentType: 'claude-code',
        code: 'auth_required',
        stderr: 'Not logged in · Please run /login',
      },
      errorRef: 'H1001',
      type: 'HeteroAgentRuntimeError',
    });
  });

  it('classifies auth details nested in a flattened error body', () => {
    expect(
      normalizeHeterogeneousFinishError('claude-code', {
        body: { stderr: 'Not logged in. Please run /login' },
        message: 'Agent execution failed',
        type: 'AgentRuntimeError',
      }),
    ).toMatchObject({ body: { agentType: 'claude-code', code: 'auth_required' } });
  });

  it('preserves an existing structured status-guide error', () => {
    const error = {
      body: {
        agentType: 'claude-code',
        code: 'auth_required',
        message: 'existing',
      },
      message: 'existing',
      type: 'HeteroAgentRuntimeError',
    };

    expect(normalizeHeterogeneousFinishError('claude-code', error)).toMatchObject(error);
    // A CLI released before the dedicated type sends the generic one.
    expect(
      normalizeHeterogeneousFinishError('claude-code', { ...error, type: 'AgentRuntimeError' }),
    ).toMatchObject(error);
  });

  it('gives an unclassified failure the dedicated type and the catch-all reference', () => {
    expect(
      normalizeHeterogeneousFinishError('codex', {
        message: 'thread-store conflict',
        type: 'AgentRuntimeError',
      }),
    ).toEqual(
      expect.objectContaining({
        errorRef: 'H9002',
        message: 'thread-store conflict',
        type: 'HeteroAgentRuntimeError',
      }),
    );
  });

  it('returns undefined when error is missing unless fallbackOnMissing is requested', () => {
    expect(normalizeHeterogeneousFinishError('claude-code', undefined)).toBeUndefined();
    expect(
      normalizeHeterogeneousFinishError('claude-code', undefined, { fallbackOnMissing: true }),
    ).toMatchObject({
      body: { agentType: 'claude-code', reason: 'missing_finish_error' },
      errorRef: 'H9002',
      message: 'claude-code finished with an error without reporting error details',
      type: 'HeteroAgentRuntimeError',
    });
  });
});
