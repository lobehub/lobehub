import type { GlobalServerConfig, LobeAgentConfig } from '@lobechat/types';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { useUserStore } from '@/store/user';

import { useHarnessSettings } from './useHarnessSettings';

const server = vi.hoisted(() => ({ serverConfig: {} as object }));
vi.mock('@/store/serverConfig', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useServerConfigStore: (selector: (state: typeof server) => unknown) => selector(server),
}));

const url = { goAgentGatewayUrl: 'https://go.test' };
const mayEnable = { ...url, goAgentGatewayConfigurable: true };
const enabled = { chatConfig: { newTopicHarness: 'go-v1' } } as LobeAgentConfig;
const codex = { ...enabled, agencyConfig: { heterogeneousProvider: { type: 'codex' } } };

const shown = (serverConfig: Partial<GlobalServerConfig>, lab: boolean, agent: object = {}) => {
  server.serverConfig = serverConfig;
  useAgentStore.setState({ agentMap: { a: agent } });
  useUserStore.setState({ preference: { lab: { showHarnessSettings: lab } } } as never);
  return renderHook(() => useHarnessSettings('a')).result.current;
};

describe('useHarnessSettings', () => {
  it('needs both the permission and the Lab preference to offer the new engine', () => {
    expect(shown(mayEnable, true)).toBe(true);
    expect(shown(mayEnable, false)).toBe(false);
    expect(shown(url, true)).toBe(false);
  });

  it('always shows an agent that is set to it, so that it can be turned off', () => {
    expect(shown(url, false, enabled)).toBe(true);
  });

  it('shows nothing on a server without the engine, or for an external agent', () => {
    expect(shown({ goAgentGatewayConfigurable: true }, true, enabled)).toBe(false);
    expect(shown(mayEnable, true, codex)).toBe(false);
  });
});
