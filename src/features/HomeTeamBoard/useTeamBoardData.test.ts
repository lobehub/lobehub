import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getTopicsStatus,
  type RealtimeStatus,
  type RealtimeTopic,
  subscribeRealtimeTopic,
  subscribeTopicsStatus,
} from '@/libs/realtime';
import { RUN_LIVE_REFRESH_MS } from '@/libs/realtime/policy';
import { cacheScope, createReplicaState } from '@/libs/replica';
import { setReplicaLivePort } from '@/libs/replica/live';
import { useClientDataSWR } from '@/libs/swr';

import {
  TEAM_BOARD_POLL_INTERVAL,
  teamBoardKey,
  useTeamBoardData,
  useTeamBoardStore,
} from './useTeamBoardData';

vi.mock('@/libs/swr', () => ({
  mutate: vi.fn().mockResolvedValue(undefined),
  useClientDataSWR: vi.fn(),
}));

const mocks = vi.hoisted(() => ({ scope: 'user-1:ws-1' }));

vi.mock('@/libs/swr/useCacheScope', () => ({
  getCacheScope: () => mocks.scope,
  isScopeTrusted: () => true,
  useCacheScope: () => mocks.scope,
}));

vi.mock('@/services/agentRunBoard', () => ({
  agentRunBoardService: { get: vi.fn() },
}));

const query = { scope: 'all', windowHours: 1 } as const;
const swrMutate = vi.fn();

const syncConfig = () => {
  const call = vi
    .mocked(useClientDataSWR)
    .mock.calls.findLast(
      ([key]) => Array.isArray(key) && key[0] === 'replica:sync' && key[1] === 'homeTeamBoard',
    );
  return call?.[2] as { refreshInterval?: number } | undefined;
};

const livePort = (status: RealtimeStatus) => {
  const topics: RealtimeTopic[] = [];
  const handlers = new Set<() => void>();
  setReplicaLivePort({
    getStatus: () => status,
    subscribe: (topic, handler) => {
      topics.push(topic);
      const run = () => handler({ kind: 'user', topic: 'runs' } as never);
      handlers.add(run);
      return () => handlers.delete(run);
    },
    subscribeStatus: () => () => {},
  });
  return { topics, notify: () => handlers.forEach((run) => run()) };
};

beforeEach(() => {
  mocks.scope = 'user-1:ws-1';
  vi.spyOn(cacheScope, 'use').mockImplementation(() => mocks.scope);
  vi.mocked(useClientDataSWR).mockReturnValue({
    data: undefined,
    error: undefined,
    isValidating: false,
    mutate: swrMutate,
  } as never);
  useTeamBoardStore.setState({
    teamBoardMap: {},
    teamBoardReplica: createReplicaState(),
  });
  swrMutate.mockClear();
});

afterEach(() => {
  setReplicaLivePort({
    getStatus: getTopicsStatus,
    subscribe: subscribeRealtimeTopic,
    subscribeStatus: subscribeTopicsStatus,
  });
  vi.restoreAllMocks();
});

describe('useTeamBoardData', () => {
  it('polls at the board cadence while push is off', () => {
    livePort('off');

    renderHook(() => useTeamBoardData(query));

    expect(syncConfig()?.refreshInterval).toBe(TEAM_BOARD_POLL_INTERVAL);
  });

  it('relaxes the poll while push is live and re-reads on a run notice', async () => {
    const port = livePort('live');

    renderHook(() => useTeamBoardData(query));

    expect(syncConfig()?.refreshInterval).toBe(RUN_LIVE_REFRESH_MS);
    expect(port.topics).toEqual([
      { kind: 'user', topic: 'runs' },
      { kind: 'user', topic: 'interventions' },
    ]);

    await act(async () => {
      port.notify();
    });
    expect(swrMutate).toHaveBeenCalled();
  });

  it('paints the board entry for the current query', () => {
    livePort('off');
    const board = { generatedAt: 1 } as never;
    useTeamBoardStore.setState({
      teamBoardMap: { [teamBoardKey({ query, scope: mocks.scope })]: board },
    });

    const { result } = renderHook(() => useTeamBoardData(query));

    expect(result.current.data).toBe(board);
  });

  it('does not retain the previous board across a cache scope change', () => {
    livePort('off');
    const board = { generatedAt: 1 } as never;
    useTeamBoardStore.setState({
      teamBoardMap: { [teamBoardKey({ query, scope: mocks.scope })]: board },
    });

    const { result, rerender } = renderHook(() => useTeamBoardData(query));
    expect(result.current.data).toBe(board);

    mocks.scope = 'user-2:ws-2';
    rerender();

    expect(result.current.data).toBeUndefined();
  });
});
