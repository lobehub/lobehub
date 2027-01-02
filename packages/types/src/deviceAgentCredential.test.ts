import { describe, expect, it } from 'vitest';

import {
  HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME,
  HETERO_BRAIN_EGRESS_PROXY_RUNTIME,
  HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
  HETERO_CODEX_LOCAL_PROXY_RUNTIME,
} from './agentRuntime';
import {
  type AgentRunCredential,
  isShellSafeRunCredential,
  localProxyRuntimeOf,
  requiredLocalProxyRuntimesOf,
} from './deviceAgentCredential';

const expiresAt = '2027-01-01T00:00:00Z';

const claudeProxy: AgentRunCredential = {
  provider: 'claude-code',
  secret: { expiresAt, token: 't', type: 'claude-oauth-local-proxy' },
};
const codexProxy: AgentRunCredential = {
  provider: 'codex',
  secret: { accountId: 'a', expiresAt, token: 't', type: 'codex-chatgpt-local-proxy' },
};
const antigravityProxy: AgentRunCredential = {
  provider: 'antigravity',
  secret: { expiresAt, token: 't', type: 'antigravity-oauth-local-proxy' },
};

describe('localProxyRuntimeOf', () => {
  it('names the capability each local-proxy credential needs', () => {
    expect(localProxyRuntimeOf(claudeProxy)).toBe(HETERO_BRAIN_LOCAL_PROXY_RUNTIME);
    expect(localProxyRuntimeOf(codexProxy)).toBe(HETERO_CODEX_LOCAL_PROXY_RUNTIME);
    expect(localProxyRuntimeOf(antigravityProxy)).toBe(HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME);
  });

  it('asks for nothing on other credentials', () => {
    expect(localProxyRuntimeOf(undefined)).toBeUndefined();
    expect(
      localProxyRuntimeOf({
        provider: 'codex',
        secret: { baseUrl: 'https://r', expiresAt, token: 't', type: 'openai-relay' },
      }),
    ).toBeUndefined();
  });
});

describe('requiredLocalProxyRuntimesOf', () => {
  const egressProxy = {
    host: '203.0.113.10',
    password: 'pw',
    port: 1080,
    protocol: 'socks5' as const,
    username: 'user',
  };

  it('requires HETERO_BRAIN_EGRESS_PROXY_RUNTIME whenever egressProxy is set', () => {
    expect(requiredLocalProxyRuntimesOf(claudeProxy)).toEqual([HETERO_BRAIN_LOCAL_PROXY_RUNTIME]);
    expect(
      requiredLocalProxyRuntimesOf({
        provider: 'claude-code',
        secret: { ...claudeProxy.secret, egressProxy } as any,
      }),
    ).toEqual([HETERO_BRAIN_LOCAL_PROXY_RUNTIME, HETERO_BRAIN_EGRESS_PROXY_RUNTIME]);
    expect(
      requiredLocalProxyRuntimesOf({
        provider: 'codex',
        secret: {
          accountId: 'a',
          egressProxy,
          expiresAt,
          token: 't',
          type: 'codex-chatgpt-local-proxy',
        },
      }),
    ).toEqual([HETERO_CODEX_LOCAL_PROXY_RUNTIME, HETERO_BRAIN_EGRESS_PROXY_RUNTIME]);
    expect(
      requiredLocalProxyRuntimesOf({
        provider: 'antigravity',
        secret: {
          egressProxy,
          expiresAt,
          token: 't',
          type: 'antigravity-oauth-local-proxy',
        },
      }),
    ).toEqual([HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME, HETERO_BRAIN_EGRESS_PROXY_RUNTIME]);
    expect(requiredLocalProxyRuntimesOf(undefined)).toEqual([]);
  });
});

describe('isShellSafeRunCredential', () => {
  it('accepts proxies and relays', () => {
    expect(isShellSafeRunCredential(claudeProxy)).toBe(true);
    expect(isShellSafeRunCredential(codexProxy)).toBe(true);
    expect(isShellSafeRunCredential(antigravityProxy)).toBe(true);
    expect(
      isShellSafeRunCredential({
        provider: 'antigravity',
        secret: { baseUrl: 'https://r', expiresAt, token: 't', type: 'gemini-relay' },
      }),
    ).toBe(true);
  });

  it('refuses raw tokens a shell could read', () => {
    expect(
      isShellSafeRunCredential({
        provider: 'claude-code',
        secret: { expiresAt, token: 't', type: 'claude-oauth-token' },
      }),
    ).toBe(false);
    expect(
      isShellSafeRunCredential({
        provider: 'codex',
        secret: { accountId: 'a', expiresAt, token: 't', type: 'chatgpt-auth-tokens' },
      }),
    ).toBe(false);
  });
});
