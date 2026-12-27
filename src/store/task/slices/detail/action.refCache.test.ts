import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheScope, createReplicaState } from '@/libs/replica';
import { broadcastCacheScope, resetCacheScopeBroadcast } from '@/libs/replica/cacheScopeEvents';
import { mutate, useClientDataSWR } from '@/libs/swr';
import { taskService } from '@/services/task';

import { useTaskStore } from '../../store';
import { taskDetailResource, taskRefIdResource } from './projection';

vi.mock('@/services/task', () => ({
  taskService: { find: vi.fn(), getDetail: vi.fn(), groupList: vi.fn(), list: vi.fn() },
}));
vi.mock('@/libs/swr', () => ({
  mutate: vi.fn().mockResolvedValue(undefined),
  useClientDataSWR: vi.fn(() => ({ isValidating: false, mutate: vi.fn() })),
}));

const detail = {
  id: 'task_1',
  identifier: 'T-1',
  instruction: 'test',
  name: 'Cached',
  status: 'backlog',
};

let scope: string;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(mutate).mockResolvedValue(undefined);
  vi.mocked(useClientDataSWR).mockImplementation(
    () => ({ isValidating: false, mutate: vi.fn() }) as never,
  );
  resetCacheScopeBroadcast();
  scope = `task-ref-${crypto.randomUUID()}:personal`;
  vi.spyOn(cacheScope, 'get').mockImplementation(() => scope);
  vi.spyOn(cacheScope, 'use').mockImplementation(() => scope);
  vi.spyOn(cacheScope, 'canPersist').mockReturnValue(true);
  // Each test runs in its own scope, which also resets the store's per-scope
  // bookkeeping (resolved reads, prefetch timestamps).
  broadcastCacheScope(scope);
  useTaskStore.setState({
    activeTaskId: undefined,
    activeTaskRef: undefined,
    taskDetailMap: {},
    taskDetailReplica: createReplicaState(),
    taskGroupListMap: {},
    taskGroupListReplica: createReplicaState(),
    taskListMap: {},
    taskListReplica: createReplicaState(),
    taskRefIdMap: {},
    taskRefIdReplica: createReplicaState(),
    taskRefIndex: {},
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** `useClientDataSWR` calls whose key starts with `prefix`, with their fetchers. */
const swrCalls = (prefix: string) =>
  vi
    .mocked(useClientDataSWR)
    .mock.calls.filter(([key]) => Array.isArray(key) && key[0] === prefix)
    .map(([key, fetcher]) => ({ fetcher: fetcher as () => Promise<any>, key: key as unknown[] }));

/** Run the task list's network sync once, as a mounted list would. */
const loadTaskList = async (items: { id: string; identifier: string }[]) => {
  vi.mocked(taskService.list).mockResolvedValue({
    data: items.map((item) => ({ ...item, status: 'backlog' })),
    success: true,
    total: items.length,
  } as never);
  renderHook(() => useTaskStore.getState().useFetchTaskList({ allAgents: true }));
  const sync = swrCalls('replica:sync').find(({ key }) => key[1] === 'taskList');
  await sync!.fetcher();
};

describe('task reference cache', () => {
  it('indexes list rows so opening one by identifier skips the resolving read', async () => {
    await loadTaskList([{ id: 'task_1', identifier: 'T-1' }]);
    expect(useTaskStore.getState().taskRefIndex['T-1']).toBe('task_1');

    vi.mocked(useClientDataSWR).mockClear();
    renderHook(() => useTaskStore.getState().useFetchTaskDetail('T-1'));

    // No `taskRef` resolution is mounted, and the detail sync is keyed by id.
    expect(swrCalls('taskRef').every(({ key }) => key === null)).toBe(true);
    expect(
      swrCalls('replica:sync').some(({ key }) => key[1] === 'taskDetail' && key.includes('task_1')),
    ).toBe(true);
    expect(taskService.getDetail).not.toHaveBeenCalledWith('T-1');
  });

  it('indexes board cards and detail subtasks', async () => {
    vi.mocked(taskService.groupList).mockResolvedValue({
      data: [{ key: 'backlog', tasks: [{ id: 'task_2', identifier: 'T-2', status: 'backlog' }] }],
      success: true,
    } as never);
    renderHook(() =>
      useTaskStore.getState().useFetchTaskGroupList({ allAgents: true, groupBy: 'status' }),
    );
    await swrCalls('replica:sync')
      .find(({ key }) => key[1] === 'taskGroupList')!
      .fetcher();
    expect(useTaskStore.getState().taskRefIndex['T-2']).toBe('task_2');

    vi.mocked(taskService.getDetail).mockResolvedValue({
      data: {
        ...detail,
        subtasks: [
          {
            children: [{ id: 'task_4', identifier: 'T-4', status: 'backlog' }],
            id: 'task_3',
            identifier: 'T-3',
            status: 'backlog',
          },
        ],
      },
      success: true,
    } as never);
    await useTaskStore.getState().fetchTaskDetail('task_1');
    expect(useTaskStore.getState().taskRefIndex).toMatchObject({
      'T-3': 'task_3',
      'T-4': 'task_4',
    });
  });

  it('persists identifiers, so a reload paints the cached detail without asking the server', async () => {
    await loadTaskList([{ id: 'task_1', identifier: 'T-1' }]);
    await waitFor(async () =>
      expect(await taskRefIdResource.storage!.get({ queryKey: 'T-1', scope })).toMatchObject({
        data: 'task_1',
      }),
    );
    await taskDetailResource.storage!.set(
      { queryKey: 'task_1', scope },
      { data: detail, updatedAt: 1 },
    );

    // A reload: memory is empty, storage is not.
    useTaskStore.setState({
      taskDetailMap: {},
      taskDetailReplica: createReplicaState(),
      taskRefIdMap: {},
      taskRefIdReplica: createReplicaState(),
      taskRefIndex: {},
    });
    vi.mocked(taskService.getDetail).mockClear();
    let answer!: (value: never) => void;
    vi.mocked(taskService.getDetail).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    // The route loader seeds the first frame from storage while the server
    // read (by id, never the identifier) is still in flight.
    await useTaskStore.getState().preHydrateTaskDetail('T-1');
    expect(useTaskStore.getState().taskDetailMap.task_1).toMatchObject({ name: 'Cached' });
    expect(useTaskStore.getState().taskRefIndex['T-1']).toBe('task_1');
    expect(taskService.getDetail).toHaveBeenCalledTimes(1);
    expect(taskService.getDetail).toHaveBeenCalledWith('task_1');
    answer({ data: detail, success: true } as never);
  });

  it('starts the detail read in the route loader and hands it to the page sync', async () => {
    // A list row named the id, but its detail is not in memory: the loader
    // sends the read at navigation, and the page's fetch takes it.
    await loadTaskList([{ id: 'task_1', identifier: 'T-1' }]);
    vi.mocked(taskService.getDetail).mockClear();
    vi.mocked(taskService.getDetail).mockResolvedValue({ data: detail, success: true } as never);

    await useTaskStore.getState().preHydrateTaskDetail('T-1');
    expect(taskService.getDetail).toHaveBeenCalledTimes(1);
    expect(taskService.getDetail).toHaveBeenCalledWith('task_1');

    await useTaskStore.getState().fetchTaskDetail('T-1');
    expect(taskService.getDetail).toHaveBeenCalledTimes(1);
    expect(useTaskStore.getState().taskDetailMap.task_1).toMatchObject({ name: 'Cached' });
  });

  it('starts no early read for a detail already in memory', async () => {
    useTaskStore.getState().internal_dispatchTaskDetail({
      id: 'task_1',
      type: 'setTaskDetail',
      value: detail as never,
    });
    vi.mocked(taskService.getDetail).mockClear();

    await useTaskStore.getState().preHydrateTaskDetail('T-1');

    expect(taskService.getDetail).not.toHaveBeenCalled();
  });

  it('answers the mounted resolution from the persisted row before the server', async () => {
    await taskRefIdResource.storage!.set(
      { queryKey: 'T-1', scope },
      { data: 'task_1', updatedAt: 1 },
    );

    renderHook(() => useTaskStore.getState().useFetchTaskDetail('T-1'));
    const resolution = swrCalls('taskRef').find(({ key }) => key?.[2] === 'T-1');

    await expect(resolution!.fetcher()).resolves.toBe('task_1');
    expect(taskService.getDetail).not.toHaveBeenCalled();
  });

  it('falls back to the resolving read for an identifier this browser has never seen', async () => {
    vi.mocked(taskService.getDetail).mockResolvedValue({ data: detail, success: true } as never);

    renderHook(() => useTaskStore.getState().useFetchTaskDetail('T-1'));
    const resolution = swrCalls('taskRef').find(({ key }) => key?.[2] === 'T-1');

    await expect(resolution!.fetcher()).resolves.toBe('task_1');
    expect(taskService.getDetail).toHaveBeenCalledWith('T-1');
  });

  it('clears the in-memory index on a scope switch and keeps rows to their scope', async () => {
    await loadTaskList([{ id: 'task_1', identifier: 'T-1' }]);
    const previous = scope;
    scope = `task-ref-${crypto.randomUUID()}:workspace`;
    broadcastCacheScope(scope);

    expect(useTaskStore.getState().taskRefIndex).toEqual({});
    await useTaskStore.getState().preHydrateTaskDetail('T-1');
    expect(useTaskStore.getState().taskRefIndex['T-1']).toBeUndefined();
    await waitFor(async () =>
      expect(
        await taskRefIdResource.storage!.get({ queryKey: 'T-1', scope: previous }),
      ).toMatchObject({ data: 'task_1' }),
    );
  });
});

describe('prefetchTaskDetail', () => {
  it('reads a detail once and sends nothing for a repeated hover', async () => {
    vi.mocked(taskService.getDetail).mockResolvedValue({ data: detail, success: true } as never);

    await useTaskStore.getState().prefetchTaskDetail('task_1');
    await useTaskStore.getState().prefetchTaskDetail('task_1');

    expect(taskService.getDetail).toHaveBeenCalledTimes(1);
    expect(useTaskStore.getState().taskDetailMap.task_1).toMatchObject({ name: 'Cached' });
  });

  it('joins a read already in flight', async () => {
    vi.mocked(taskService.getDetail).mockResolvedValue({ data: detail, success: true } as never);

    await Promise.all([
      useTaskStore.getState().fetchTaskDetail('task_1'),
      useTaskStore.getState().prefetchTaskDetail('task_1'),
    ]);

    expect(taskService.getDetail).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a detail the server just confirmed', async () => {
    vi.mocked(taskService.getDetail).mockResolvedValue({ data: detail, success: true } as never);
    await useTaskStore.getState().fetchTaskDetail('task_1');
    vi.mocked(taskService.getDetail).mockClear();

    await useTaskStore.getState().prefetchTaskDetail('task_1');

    expect(taskService.getDetail).not.toHaveBeenCalled();
  });

  it('fails silently and lets the next hover try again', async () => {
    vi.mocked(taskService.getDetail).mockRejectedValueOnce(new Error('offline'));

    await expect(useTaskStore.getState().prefetchTaskDetail('task_1')).resolves.toBeUndefined();

    vi.mocked(taskService.getDetail).mockResolvedValue({ data: detail, success: true } as never);
    await useTaskStore.getState().prefetchTaskDetail('task_1');
    expect(taskService.getDetail).toHaveBeenCalledTimes(2);
  });

  it('leaves the opened task to its page sync instead of sending a second read', async () => {
    useTaskStore.setState({ activeTaskId: 'task_1', activeTaskRef: 'T-1' });

    await useTaskStore.getState().prefetchTaskDetail('task_1');

    expect(taskService.getDetail).not.toHaveBeenCalled();
  });

  it('skips a reference it cannot map to an id', async () => {
    await useTaskStore.getState().prefetchTaskDetail('T-9');
    expect(taskService.getDetail).not.toHaveBeenCalled();
  });
});
