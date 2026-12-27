/**
 * @vitest-environment happy-dom
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentService } from '@/services/agent';
import { useAgentStore } from '@/store/agent';
import { useUserStore } from '@/store/user';

import { useRefreshConfigOnOpen } from './useRefreshConfigOnOpen';

const AGENT_ID = 'agent-refresh-on-open';

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('useRefreshConfigOnOpen', () => {
  it('shows an instruction changed elsewhere although the layout sync stays mounted', async () => {
    const read = vi.spyOn(agentService, 'getAgentConfigById');
    read.mockResolvedValue({ id: AGENT_ID, systemRole: '2K rule' } as never);
    act(() => {
      useUserStore.setState({ isSignedIn: true });
      useAgentStore.setState({ activeAgentId: AGENT_ID });
    });
    const readPrompt = () => useAgentStore.getState().agentMap[AGENT_ID]?.systemRole;

    renderHook(() => useAgentStore.getState().useFetchAgentConfig(true, AGENT_ID));
    await waitFor(() => expect(readPrompt()).toBe('2K rule'));

    read.mockResolvedValue({ id: AGENT_ID, systemRole: '1K rule' } as never);
    renderHook(() => useRefreshConfigOnOpen());

    await waitFor(() => expect(readPrompt()).toBe('1K rule'));
  });
});
