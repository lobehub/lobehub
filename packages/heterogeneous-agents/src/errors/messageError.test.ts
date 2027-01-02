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
  it("reclassifies an older CLI's server_overloaded payload when the text is an account rate-limit rejection", () => {
    const rawError =
      "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.";
    const result = normalizeHeterogeneousMessageError({
      type: 'HeteroAgentRuntimeError',
      message: rawError,
      body: {
        agentType: 'claude-code',
        code: 'overloaded',
        details: { kind: 'server_overloaded' },
        error: rawError,
        message: rawError,
        stderr: rawError,
      },
    });
    expect(result).toMatchObject({
      errorRef: 'H2001',
      attribution: 'user',
      countAsFailure: false,
      retryable: false,
      type: 'HeteroAgentRuntimeError',
      body: {
        agentType: 'claude-code',
        clearEchoedContent: true,
        code: 'rate_limit',
        details: { kind: 'usage_limit' },
      },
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
  it.each([
    [
      'deepseek-harness',
      'ACP request failed (session/prompt): llm-deepseek: no API key for provider route "deepseek-official"',
      'H1001',
    ],
    ['codex', 'Missing environment variable: `OPENAI_API_KEY`.', 'H1001'],
    [
      'codex',
      'stream disconnected before completion: Empty response received. Please retry.',
      'H5001',
    ],
    ['codex', 'exceeded retry limit, last status: 429 Too Many Requests', 'H3002'],
    [
      'claude-code',
      'Error: --resume requires a valid session ID or session title when used with --print.',
      'H7001',
    ],
    ['pi', 'Pi RPC produced no events for 600000ms', 'H5001'],
    ['deepseek-harness', 'DeepSeek Harness ACP exited unexpectedly (code 9, signal null)', 'H8003'],
    [
      'deepseek-harness',
      'getaddrinfo ENOTFOUND api.example.com\nDeepSeek Harness ACP exited unexpectedly (code 1, signal null)',
      'H5001',
    ],
    ['claude-code', 'Not logged in · Please run /login', 'H1001'],
    ['claude-code', 'API Error: 402 Credit balance is too low', 'H2002'],
    ['antigravity', 'ACP request timed out: session/new', 'H5001'],
    ['claude-code', 'fetch failed', 'H5001'],
    [
      'deepseek-harness',
      'ACP request failed (session/resume): Invalid params: session is not resumable: 00000000-0000',
      'H7001',
    ],
    ['deepseek-harness', 'spawn dsh ENOENT', 'H8001'],
    [
      'claude-code',
      'Claude Code could not authenticate. Sign in again or refresh its credentials, then retry.',
      'H1001',
    ],
    ['codex', 'You’ve hit your usage limit. Upgrade to Pro to continue.', 'H2001'],
    ['opencode', 'API key credit limit exceeded', 'H2002'],
    ['claude-code', 'API Error: Repeated 529 Overloaded errors', 'H3001'],
    ['claude-code', 'API Error: 503 upstream unavailable', 'H3001'],
    ['codex', 'Selected model is at capacity. Please try a different model.', 'H3001'],
    ['claude-code', 'API Error: Unable to connect to API (ConnectionRefused)', 'H5001'],
    ['claude-code', 'read ECONNRESET', 'H5001'],
    ['codex', 'Reconnecting... 5/5 (request timed out)', 'H5001'],
    ['codex', 'stream closed before response.completed', 'H5001'],
    ['codex', 'no rollout found for thread id 00000000-0000', 'H7001'],
    ['codex', 'Codex CLI was not found', 'H8001'],
    [
      'trae',
      'TRAE CLI was not found. Install it and make sure `traecli` can be executed.',
      'H8001',
    ],
    ['claude-code', 'Working directory does not exist: /Users/user/project', 'H8002'],
    [
      'codex',
      "The 'gpt-6-astra' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again.",
      'H8004',
    ],
    [
      'pi',
      'Cannot verify Pi version. Pi >= 0.80.5 is required; upgrade pi or check the install.',
      'H8004',
    ],
    ['pi', 'Pi >= 0.80.5 (stable) is required; upgrade pi to use RPC.', 'H8004'],
    ['opencode', 'Model unavailable: example/model-1', 'H9001'],
    [
      'claude-code',
      "There's an issue with the selected model (gpt-6.3-astra). It may not exist or you may not have access to it.",
      'H9001',
    ],
    [
      'codex',
      "The 'gpt-6' model is not supported when using Codex with a ChatGPT account.",
      'H9001',
    ],
  ])('classifies a bare %s failure by its text: %s', (agentType, message, errorRef) => {
    const result = toHeterogeneousRunError({ message, type: 'AgentRuntimeError' }, agentType);
    expect(result).toMatchObject({ errorRef, message, type: 'HeteroAgentRuntimeError' });
    expect(normalizeHeterogeneousMessageError(result)).toEqual(result);
  });
  it('gives a sign-in failure recognized by its text what the guide card shows', () => {
    const message = 'Not logged in · Please run /login';
    expect(
      toHeterogeneousRunError({ message, type: 'AgentRuntimeError' }, 'claude-code').body,
    ).toMatchObject({
      code: 'auth_required',
      command: 'claude',
      docsUrl: expect.stringContaining('http'),
      stderr: message,
    });
  });
  it('leaves text that only mentions a cause in the fallback', () => {
    expect(
      toHeterogeneousRunError(
        { message: 'The script printed "fetch failed" and stopped', type: 'AgentRuntimeError' },
        'claude-code',
      ),
    ).toMatchObject({ errorRef: 'H9002' });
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
