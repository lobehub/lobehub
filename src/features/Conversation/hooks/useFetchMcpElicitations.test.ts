/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useMcpAppStore } from '@/store/mcpApp/store';

import { createStore, Provider } from '../store';
import { useFetchMcpElicitations } from './useFetchMcpElicitations';

const useReplica = vi.hoisted(() => vi.fn(() => ({ data: [] })));

vi.mock('../store/mcpProjection', () => ({
  pendingMcpInputs: { useReplica },
  revalidatePendingMcpInputs: vi.fn(),
  savedMcpSteps: {},
}));

vi.mock('@/libs/swr/useCacheScope', () => ({ useCacheScope: () => 'user-1:personal' }));
vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: { user: { id: string } }) => unknown) =>
    selector({ user: { id: 'user-1' } }),
}));

const context = { agentId: 'agent-1', threadId: null, topicId: 'topic-1' };
const scopeKey = messageMapKey(context);

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    Provider,
    { createStore: () => createStore({ context, skipFetch: true }) },
    children,
  );

describe('useFetchMcpElicitations', () => {
  beforeEach(() => {
    useReplica.mockClear();
    useMcpAppStore.setState({ elicitationWatchUntil: {} });
  });

  it('activates the pending projection while a live MCP App invocation can ask, then keeps it bounded', () => {
    const { result } = renderHook(() => useFetchMcpElicitations(), { wrapper });

    expect(useReplica).toHaveBeenLastCalledWith(null, expect.any(Object));

    act(() => {
      useMcpAppStore.setState((state) => ({
        elicitationWatchUntil: { ...state.elicitationWatchUntil, [scopeKey]: Date.now() + 60_000 },
      }));
    });

    expect(useReplica).toHaveBeenLastCalledWith(
      { scope: 'user-1:personal', threadId: null, topicId: 'topic-1' },
      expect.any(Object),
    );
    expect(result.current).toEqual({ data: [] });
  });

  it('does not activate a completed conversation for an expired view invocation', () => {
    useMcpAppStore.setState((state) => ({
      elicitationWatchUntil: { ...state.elicitationWatchUntil, [scopeKey]: Date.now() - 1 },
    }));

    renderHook(() => useFetchMcpElicitations(), { wrapper });

    expect(useReplica).toHaveBeenLastCalledWith(null, expect.any(Object));
  });
});
