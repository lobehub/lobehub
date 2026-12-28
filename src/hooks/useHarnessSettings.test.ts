import type { LobeAgentConfig } from '@lobechat/types';
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { useUserStore } from '@/store/user';

import { useHarnessSettings } from './useHarnessSettings';

const enabled = { chatConfig: { newTopicHarness: 'go-v1' } } as LobeAgentConfig;
const codex = { ...enabled, agencyConfig: { heterogeneousProvider: { type: 'codex' } } };

const shown = (lab: boolean, agent: object = {}) => {
  useAgentStore.setState({ agentMap: { a: agent } });
  useUserStore.setState({ preference: { lab: { showHarnessSettings: lab } } } as never);
  return renderHook(() => useHarnessSettings('a')).result.current;
};

describe('useHarnessSettings', () => {
  it('shows the choice to anyone who turned the Lab preference on', () => {
    expect(shown(true)).toBe(true);
    expect(shown(false)).toBe(false);
  });

  it('always shows an agent that is set to the new engine, so that it can be turned off', () => {
    expect(shown(false, enabled)).toBe(true);
  });

  it('shows nothing for an external agent', () => {
    expect(shown(true, codex)).toBe(false);
  });
});
