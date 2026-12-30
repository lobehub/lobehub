import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { realtimeHub } from '@/libs/realtime';
import { cacheScope, createReplicaState } from '@/libs/replica';
import { useClientDataSWR } from '@/libs/swr';

import { useTaskStore } from '../../store';

vi.mock('@/libs/swr', () => ({
  mutate: vi.fn().mockResolvedValue(undefined),
  useClientDataSWR: vi.fn(),
}));

describe('task detail live replica', () => {
  beforeEach(() => {
    vi.spyOn(cacheScope, 'use').mockReturnValue(cacheScope.get());
    useTaskStore.setState({
      taskDetailMap: {},
      taskDetailReplica: createReplicaState(),
      taskRefIndex: { 'T-1': 'T-1' },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('re-reads on a run notice only while the task is in flight', () => {
    const subscribe = vi.spyOn(realtimeHub, 'subscribe');
    const swrMutate = vi.fn();
    vi.mocked(useClientDataSWR).mockReturnValue({
      isValidating: false,
      mutate: swrMutate,
    } as any);
    useTaskStore.setState({
      taskDetailMap: { 'T-1': { id: 'T-1', identifier: 'T-1', status: 'running' } as any },
    });
    const { rerender } = renderHook(() => useTaskStore.getState().useFetchTaskDetail('T-1'));

    const listening = subscribe.mock.calls.find(([topic]) => topic.kind === 'operation');
    expect(listening).toBeDefined();
    listening![1]({ kind: 'resync' });
    expect(swrMutate).toHaveBeenCalled();

    subscribe.mockClear();
    useTaskStore.setState({
      taskDetailMap: { 'T-1': { id: 'T-1', identifier: 'T-1', status: 'completed' } as any },
    });
    rerender();
    expect(subscribe).not.toHaveBeenCalled();
  });
});
