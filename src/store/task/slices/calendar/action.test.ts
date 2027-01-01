import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { realtimeHub } from '@/libs/realtime';
import { cacheScope, createReplicaState } from '@/libs/replica';
import { useClientDataSWR } from '@/libs/swr';

import { useTaskStore } from '../../store';
import { TASK_CALENDAR_REFRESH_MS } from './action';

vi.mock('@/libs/swr', () => ({
  mutate: vi.fn().mockResolvedValue(undefined),
  useClientDataSWR: vi.fn(),
}));

const params = { automated: true, limit: 500, offset: 0 } as never;

describe('task calendar live replica', () => {
  beforeEach(() => {
    vi.spyOn(cacheScope, 'use').mockReturnValue(cacheScope.get());
    useTaskStore.setState({ taskCalendarMap: {}, taskCalendarReplica: createReplicaState() });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('polls each minute while push is off and re-reads on any run notice', () => {
    const subscribe = vi.spyOn(realtimeHub, 'subscribe');
    const swrMutate = vi.fn();
    vi.mocked(useClientDataSWR).mockReturnValue({ isValidating: false, mutate: swrMutate } as any);
    renderHook(() => useTaskStore.getState().useFetchTaskCalendar(params));

    const options = vi.mocked(useClientDataSWR).mock.calls.at(-1)?.[2] as {
      refreshInterval?: number;
    };
    expect(options.refreshInterval).toBe(TASK_CALENDAR_REFRESH_MS);
    const listening = subscribe.mock.calls.find(([topic]) => topic.kind === 'operation');
    expect(listening?.[0]).toEqual({ kind: 'operation' });
    listening![1]({ kind: 'resync' });
    expect(swrMutate).toHaveBeenCalled();
  });
});
