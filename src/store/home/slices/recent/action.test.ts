/**
 * @vitest-environment happy-dom
 *
 * Recents are a replica: the sidebar paints the persisted rows on the first
 * frame, and a rename shows at once in every loaded recents query.
 */
import { randomUUID } from 'node:crypto';

import type { RecentItem } from '@lobechat/types';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { Activity, createElement, useEffect } from 'react';
import { SWRConfig, useSWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheScope } from '@/libs/replica';
import { setScopedMutate } from '@/libs/swr/mutate';
import { documentService } from '@/services/document';
import { fileService } from '@/services/file';
import { recentService } from '@/services/recent';
import { taskService } from '@/services/task';
import { topicService } from '@/services/topic';
import { useHomeStore } from '@/store/home';
import {
  HOME_TOPIC_RECENTS_PARAMS,
  type NewRecentTopic,
  TRAY_RECENTS_PARAMS,
} from '@/store/home/slices/recent/action';
import { createRecentQueryKey, initialRecentState } from '@/store/home/slices/recent/initialState';
import { docsHomeListResource, recentListResource } from '@/store/home/slices/recent/projection';
import { homeRecentSelectors } from '@/store/home/slices/recent/selectors';

const item = (id: string, title: string, type: RecentItem['type'] = 'task'): RecentItem => ({
  icon: type,
  id,
  routePath: '/',
  status: null,
  title,
  type,
  updatedAt: new Date(0),
});

type TaskUpdateResult = Awaited<ReturnType<typeof taskService.update>>;
const taskUpdateResult = {} as TaskUpdateResult;

const deferred = <T>() => {
  let reject!: (reason?: unknown) => void;
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
};

const MutateBridge = () => {
  const { mutate } = useSWRConfig();
  useEffect(() => setScopedMutate(mutate), [mutate]);
  return null;
};
const wrapper = ({ children }: PropsWithChildren) =>
  createElement(
    SWRConfig,
    { value: { dedupingInterval: 0, provider: () => new Map() } },
    createElement(MutateBridge),
    children,
  );

const SIDEBAR = createRecentQueryKey(11);
const DRAWER = createRecentQueryKey(50);
const titleOf = (queryKey: string, ref: `${RecentItem['type']}:${string}`) =>
  homeRecentSelectors.item(queryKey, ref)(useHomeStore.getState())?.title;

let scope = '';
const useScope = (next: string) => {
  scope = next;
  vi.spyOn(cacheScope, 'get').mockImplementation(() => scope);
  vi.spyOn(cacheScope, 'use').mockImplementation(() => scope);
  vi.spyOn(cacheScope, 'canPersist').mockReturnValue(true);
};

/** Load the sidebar (10 + 1 rows) and, optionally, the drawer through the real sync path. */
const load = async (sidebar: RecentItem[], drawer?: RecentItem[]) => {
  vi.spyOn(recentService, 'getAll').mockImplementation(async (limit) =>
    limit === 50 ? (drawer ?? []) : sidebar,
  );
  renderHook(
    () => {
      useHomeStore((s) => s.useFetchRecents)(true, 10);
      useHomeStore((s) => s.useFetchAllRecents)(!!drawer);
    },
    { wrapper },
  );
  await waitFor(() => {
    expect(useHomeStore.getState().recentListMap[SIDEBAR]).toBeDefined();
    if (drawer) expect(useHomeStore.getState().recentListMap[DRAWER]).toBeDefined();
  });
};

beforeEach(() => {
  useScope(`recent-user-${randomUUID()}:personal`);
  act(() => useHomeStore.setState({ ...initialRecentState }));
  vi.spyOn(fileService, 'getDocsHomeItems').mockImplementation(() => new Promise(() => {}));
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('recents replica', () => {
  it('uses the same sidebar feed for the overflow probe and the drawer', async () => {
    await load([], []);
    expect(recentService.getAll).toHaveBeenCalledWith(11, 'sidebar', false, undefined, undefined);
    expect(recentService.getAll).toHaveBeenCalledWith(50, 'sidebar', false, undefined, undefined);
  });

  it('paints the persisted rows before the network answers', async () => {
    await recentListResource.storage!.set(
      { queryKey: recentListResource.storageKey({ limit: 11 }), scope },
      { data: [item('a', 'Cached', 'topic')], updatedAt: 1 },
    );
    vi.spyOn(recentService, 'getAll').mockImplementation(() => new Promise(() => {}));

    const { result } = renderHook(() => useHomeStore((s) => s.useFetchRecents)(true, 10), {
      wrapper,
    });

    await waitFor(() => expect(titleOf(SIDEBAR, 'topic:a')).toBe('Cached'));
    expect(result.current.isValidating).toBe(true);
  });

  it('does not fetch while logged out', () => {
    const getAll = vi.spyOn(recentService, 'getAll');
    renderHook(() => useHomeStore((s) => s.useFetchRecents)(false, 10), { wrapper });
    expect(getAll).not.toHaveBeenCalled();
  });

  it('shows an optimistic title and rolls it back when persistence fails', async () => {
    await load([item('a', 'Old')]);
    const request = deferred<TaskUpdateResult>();
    vi.spyOn(taskService, 'update').mockReturnValue(request.promise);

    const renamePromise = useHomeStore
      .getState()
      .renameRecent({ id: 'a', title: 'Draft', type: 'task' });
    expect(titleOf(SIDEBAR, 'task:a')).toBe('Draft');

    request.reject(new Error('failed'));
    await expect(renamePromise).rejects.toThrow('failed');
    expect(titleOf(SIDEBAR, 'task:a')).toBe('Old');
  });

  it('renames the entity in every loaded query, not same-id rows of other types', async () => {
    await load(
      [item('same', 'Task')],
      [item('same', 'Task'), item('same', 'Document', 'document')],
    );
    vi.spyOn(taskService, 'update').mockResolvedValue(taskUpdateResult);

    await act(() =>
      useHomeStore.getState().renameRecent({ id: 'same', title: 'Renamed', type: 'task' }),
    );

    expect(titleOf(SIDEBAR, 'task:same')).toBe('Renamed');
    expect(titleOf(DRAWER, 'task:same')).toBe('Renamed');
    expect(titleOf(DRAWER, 'document:same')).toBe('Document');
  });

  it('carries the slug source with a task rename', async () => {
    await load([item('a', 'Old')]);
    vi.spyOn(taskService, 'update').mockResolvedValue(taskUpdateResult);

    await act(() => useHomeStore.getState().renameRecent({ id: 'a', title: 'New', type: 'task' }));

    expect(homeRecentSelectors.item(SIDEBAR, 'task:a')(useHomeStore.getState())).toMatchObject({
      slugTitle: 'New',
      title: 'New',
    });
  });

  it('serializes repeated renames and keeps the latest optimistic title', async () => {
    await load([item('a', 'Old')]);
    const firstRequest = deferred<TaskUpdateResult>();
    const secondRequest = deferred<TaskUpdateResult>();
    const updateSpy = vi
      .spyOn(taskService, 'update')
      .mockReturnValueOnce(firstRequest.promise)
      .mockReturnValueOnce(secondRequest.promise);

    const firstRename = useHomeStore
      .getState()
      .renameRecent({ id: 'a', title: 'First', type: 'task' });
    const secondRename = useHomeStore
      .getState()
      .renameRecent({ id: 'a', title: 'Second', type: 'task' });

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(titleOf(SIDEBAR, 'task:a')).toBe('Second');

    firstRequest.resolve(taskUpdateResult);
    await firstRename;
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(2));
    expect(titleOf(SIDEBAR, 'task:a')).toBe('Second');

    secondRequest.resolve(taskUpdateResult);
    await secondRename;
    expect(titleOf(SIDEBAR, 'task:a')).toBe('Second');
  });

  it('keeps a newer pending rename when an older one fails', async () => {
    await load([item('a', 'Old')]);
    const firstRequest = deferred<TaskUpdateResult>();
    const secondRequest = deferred<TaskUpdateResult>();
    vi.spyOn(taskService, 'update')
      .mockReturnValueOnce(firstRequest.promise)
      .mockReturnValueOnce(secondRequest.promise);

    const firstRename = useHomeStore
      .getState()
      .renameRecent({ id: 'a', title: 'First', type: 'task' });
    const secondRename = useHomeStore
      .getState()
      .renameRecent({ id: 'a', title: 'Second', type: 'task' });

    firstRequest.reject(new Error('failed'));
    await expect(firstRename).rejects.toThrow('failed');
    expect(titleOf(SIDEBAR, 'task:a')).toBe('Second');

    secondRequest.resolve(taskUpdateResult);
    await secondRename;
  });
});

const HOME_TOPICS = createRecentQueryKey(HOME_TOPIC_RECENTS_PARAMS.limit, {
  types: HOME_TOPIC_RECENTS_PARAMS.types,
  view: HOME_TOPIC_RECENTS_PARAMS.view,
});
const TRAY = createRecentQueryKey(TRAY_RECENTS_PARAMS.limit, {
  types: TRAY_RECENTS_PARAMS.types,
  view: TRAY_RECENTS_PARAMS.view,
});
const rowsOf = (queryKey: string) => homeRecentSelectors.query(queryKey)(useHomeStore.getState());
const seed = (
  params: typeof HOME_TOPIC_RECENTS_PARAMS | typeof TRAY_RECENTS_PARAMS,
  rows: RecentItem[],
  at = scope,
) =>
  recentListResource.storage!.set(
    { queryKey: recentListResource.storageKey(params), scope: at },
    { data: rows, updatedAt: 1 },
  );

describe('Home topic and tray recents on the recentList replica', () => {
  it('keeps each query in its own entry, apart from the sidebar', () => {
    expect(new Set([SIDEBAR, DRAWER, HOME_TOPICS, TRAY]).size).toBe(4);
    // Do not hydrate old task-and-document snapshots.
    expect(SIDEBAR).not.toBe('limit:11');
    expect(DRAWER).not.toBe('limit:50');
  });

  it('asks the server for the same rows as before', async () => {
    const getAll = vi.spyOn(recentService, 'getAll').mockResolvedValue([]);

    renderHook(
      () => {
        useHomeStore((s) => s.useFetchHomeTopicRecents)(true);
        useHomeStore((s) => s.useFetchTrayRecents)(true);
      },
      { wrapper },
    );

    await waitFor(() => expect(getAll).toHaveBeenCalledTimes(2));
    // Home: own topics with previews; tray: own recents of every type.
    expect(getAll).toHaveBeenCalledWith(15, ['topic'], true, true, false);
    expect(getAll).toHaveBeenCalledWith(10, undefined, false, true, false);
  });

  it('paints persisted Home topics and tray rows before the network, then replaces them', async () => {
    await seed(HOME_TOPIC_RECENTS_PARAMS, [item('t1', 'Cached topic', 'topic')]);
    await seed(TRAY_RECENTS_PARAMS, [item('d1', 'Cached doc', 'document')]);
    const response = deferred<RecentItem[]>();
    vi.spyOn(recentService, 'getAll').mockReturnValue(response.promise);

    renderHook(
      () => {
        useHomeStore((s) => s.useFetchHomeTopicRecents)(true);
        useHomeStore((s) => s.useFetchTrayRecents)(true);
      },
      { wrapper },
    );

    await waitFor(() => {
      expect(rowsOf(HOME_TOPICS)?.[0].title).toBe('Cached topic');
      expect(rowsOf(TRAY)?.[0].title).toBe('Cached doc');
    });
    expect(homeRecentSelectors.isQueryConfirmed(HOME_TOPICS)(useHomeStore.getState())).toBe(false);

    await act(async () => response.resolve([item('t2', 'Fresh', 'topic')]));

    await waitFor(() => {
      expect(rowsOf(HOME_TOPICS)?.map((row) => row.title)).toEqual(['Fresh']);
      expect(rowsOf(TRAY)?.map((row) => row.title)).toEqual(['Fresh']);
    });
    expect(homeRecentSelectors.isQueryConfirmed(HOME_TOPICS)(useHomeStore.getState())).toBe(true);
  });

  it('treats a hydrated empty snapshot as unconfirmed until the server answers', async () => {
    await seed(HOME_TOPIC_RECENTS_PARAMS, []);
    const response = deferred<RecentItem[]>();
    vi.spyOn(recentService, 'getAll').mockReturnValue(response.promise);

    const { result } = renderHook(() => useHomeStore((s) => s.useFetchHomeTopicRecents)(true), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isHydrated).toBe(true));
    expect(rowsOf(HOME_TOPICS)).toEqual([]);
    expect(homeRecentSelectors.isQueryConfirmed(HOME_TOPICS)(useHomeStore.getState())).toBe(false);

    await act(async () => response.resolve([]));
    await waitFor(() =>
      expect(homeRecentSelectors.isQueryConfirmed(HOME_TOPICS)(useHomeStore.getState())).toBe(true),
    );
  });

  it("never paints another identity's rows", async () => {
    await seed(HOME_TOPIC_RECENTS_PARAMS, [item('t1', 'Theirs', 'topic')], `${scope}-other`);
    vi.spyOn(recentService, 'getAll').mockImplementation(() => new Promise(() => {}));

    const { result } = renderHook(() => useHomeStore((s) => s.useFetchHomeTopicRecents)(true), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isHydrated).toBe(true));
    expect(rowsOf(HOME_TOPICS)).toBeUndefined();
  });

  it('keeps the last rows when a background refresh fails', async () => {
    const getAll = vi
      .spyOn(recentService, 'getAll')
      .mockResolvedValueOnce([item('t1', 'Kept', 'topic')]);
    const { result } = renderHook(() => useHomeStore((s) => s.useFetchTrayRecents)(true), {
      wrapper,
    });
    await waitFor(() => expect(rowsOf(TRAY)?.[0].title).toBe('Kept'));

    getAll.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      await result.current.revalidate().catch(() => undefined);
    });

    expect(rowsOf(TRAY)?.map((row) => row.title)).toEqual(['Kept']);
  });

  it('sends one request when several surfaces mount the same query', async () => {
    const getAll = vi.spyOn(recentService, 'getAll').mockResolvedValue([]);

    const { rerender } = renderHook(
      ({ late }: { late: boolean }) => {
        useHomeStore((s) => s.useFetchTrayRecents)(true);
        useHomeStore((s) => s.useFetchTrayRecents)(true);
        // A surface that mounts after the first answer (e.g. the titlebar remounting).
        useHomeStore((s) => s.useFetchTrayRecents)(late);
      },
      { initialProps: { late: false }, wrapper },
    );
    await waitFor(() => expect(rowsOf(TRAY)).toEqual([]));
    rerender({ late: true });
    await act(async () => {});

    expect(getAll).toHaveBeenCalledTimes(1);
  });

  it('refreshes the tray on demand even inside the dedupe window', async () => {
    const getAll = vi.spyOn(recentService, 'getAll').mockResolvedValue([]);
    const { result } = renderHook(() => useHomeStore((s) => s.useFetchTrayRecents)(true), {
      wrapper,
    });
    await waitFor(() => expect(getAll).toHaveBeenCalledTimes(1));

    getAll.mockResolvedValueOnce([item('t1', 'Now running', 'topic')]);
    await act(() => result.current.revalidate());

    expect(getAll).toHaveBeenCalledTimes(2);
    expect(rowsOf(TRAY)?.[0].title).toBe('Now running');
  });

  it('carries a rename into the Home topics and the tray, and persists it', async () => {
    vi.spyOn(recentService, 'getAll').mockResolvedValue([item('t1', 'Old', 'topic')]);
    vi.spyOn(topicService, 'updateTopic').mockResolvedValue(undefined as never);
    renderHook(
      () => {
        useHomeStore((s) => s.useFetchHomeTopicRecents)(true);
        useHomeStore((s) => s.useFetchTrayRecents)(true);
      },
      { wrapper },
    );
    await waitFor(() => expect(rowsOf(TRAY)).toHaveLength(1));
    await waitFor(() => expect(rowsOf(HOME_TOPICS)).toHaveLength(1));

    await act(() =>
      useHomeStore.getState().renameRecent({ id: 't1', title: 'New', type: 'topic' }),
    );

    expect(rowsOf(HOME_TOPICS)?.[0].title).toBe('New');
    expect(rowsOf(TRAY)?.[0].title).toBe('New');
    await waitFor(async () =>
      expect(
        (
          await recentListResource.storage!.get({
            queryKey: recentListResource.storageKey(TRAY_RECENTS_PARAMS),
            scope,
          })
        )?.data[0].title,
      ).toBe('New'),
    );
  });

  it('refetches the Home topics and the tray with the other recents', async () => {
    const getAll = vi.spyOn(recentService, 'getAll').mockResolvedValue([]);
    renderHook(
      () => {
        useHomeStore((s) => s.useFetchHomeTopicRecents)(true);
        useHomeStore((s) => s.useFetchTrayRecents)(true);
      },
      { wrapper },
    );
    await waitFor(() => expect(getAll).toHaveBeenCalledTimes(2));

    await act(() => useHomeStore.getState().refreshRecents());

    expect(getAll).toHaveBeenCalledTimes(4);
  });
});

type DocsHomeItem = Awaited<ReturnType<typeof fileService.getDocsHomeItems>>[number];

const homeItem = (id: string, sourceType: 'document' | 'file' = 'document'): DocsHomeItem =>
  ({
    createdAt: new Date(0),
    fileType: sourceType === 'document' ? 'custom/document' : 'image/png',
    id,
    knowledgeBaseIds: ['kb-1'],
    metadata: { emoji: '📄', heavy: 'x'.repeat(10) },
    name: id,
    sourceType,
    updatedAt: new Date(0),
    uploader: { avatar: null, fullName: 'Ada', id: 'user-1', username: 'ada' },
    userId: 'user-1',
  }) as unknown as DocsHomeItem;

const storedRow = <T>(
  resource: { storage?: { get: (key: { queryKey: string; scope: string }) => Promise<T> } },
  queryKey: string,
) => resource.storage!.get({ queryKey, scope });

describe('recents follow a conversation as it is sent', () => {
  const sidebarIds = () => useHomeStore.getState().recentListMap[SIDEBAR]?.map(({ id }) => id);
  const start = () => {
    let topic!: NewRecentTopic;
    act(() => {
      topic = useHomeStore
        .getState()
        .startRecentTopic({ agentId: 'agt_1', message: '**Plan** a trip' });
    });
    return topic;
  };
  const persisted = async () =>
    (
      await recentListResource.storage!.get({
        queryKey: recentListResource.storageKey({ limit: 11 }),
        scope,
      })
    )?.data?.map(({ id }) => id);

  it('lists a new conversation at once, then under the id the server gave it', async () => {
    await load([item('old', 'Old', 'topic')], [item('old', 'Old', 'topic')]);
    const topic = start();

    for (const key of [SIDEBAR, DRAWER])
      expect(useHomeStore.getState().recentListMap[key][0]).toMatchObject({
        creating: true,
        routePath: '/topic?agent=agt_1',
        title: 'Plan a trip',
      });

    act(() => topic.confirm('tpc_new'));

    const rows = useHomeStore.getState().recentListMap[SIDEBAR];
    expect(rows.map(({ id }) => id)).toEqual(['tpc_new', 'old']);
    expect(rows[0]).toMatchObject({ routePath: '/agent/agt_1/tpc_new', title: 'Plan a trip' });
    expect(rows[0].creating).toBeUndefined();
    await waitFor(async () => expect(await persisted()).toEqual(['tpc_new', 'old']));

    // The send settles after the topic was created: nothing is taken back.
    act(() => topic.discard());
    expect(sidebarIds()).toEqual(['tpc_new', 'old']);
  });

  it('keeps the new row through a refetch, and never persists it unconfirmed', async () => {
    await load([item('old', 'Old', 'topic')]);
    start();
    vi.mocked(recentService.getAll).mockResolvedValue([item('other', 'Other', 'topic')]);
    await act(() => useHomeStore.getState().refreshRecents());

    expect(sidebarIds()).toEqual([expect.stringMatching(/^tpc_/), 'other']);
    expect(await persisted()).not.toContainEqual(sidebarIds()![0]);
  });

  it('does not list the topic twice when the server already returned it', async () => {
    await load([item('old', 'Old', 'topic')]);
    const topic = start();
    vi.mocked(recentService.getAll).mockResolvedValue([item('tpc_new', 'Server', 'topic')]);
    await act(() => useHomeStore.getState().refreshRecents());
    act(() => topic.confirm('tpc_new'));

    expect(sidebarIds()).toEqual(['tpc_new']);
    expect(titleOf(SIDEBAR, 'topic:tpc_new')).toBe('Server');
  });

  it('takes the row back when the send ends without a topic', async () => {
    await load([item('old', 'Old', 'topic')]);
    const topic = start();
    act(() => topic.discard());

    expect(sidebarIds()).toEqual(['old']);
  });

  it('moves the topic of a new message to the top and refetches', async () => {
    await load([item('a', 'A', 'topic'), item('b', 'B', 'topic')]);
    const request = deferred<RecentItem[]>();
    vi.mocked(recentService.getAll).mockClear();
    vi.mocked(recentService.getAll).mockReturnValue(request.promise);

    let touched!: Promise<void>;
    act(() => {
      touched = useHomeStore.getState().touchRecentTopic('b');
    });
    expect(sidebarIds()).toEqual(['b', 'a']);
    await waitFor(() => expect(recentService.getAll).toHaveBeenCalledTimes(1));

    request.resolve([item('b', 'B', 'topic'), item('a', 'A', 'topic'), item('c', 'C', 'topic')]);
    await act(() => touched);
    expect(sidebarIds()).toEqual(['b', 'a', 'c']);
  });

  it('asks again when the topic was created while the first load was in flight', async () => {
    const first = deferred<RecentItem[]>();
    vi.spyOn(recentService, 'getAll')
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue([item('tpc_new', 'New', 'topic'), item('old', 'Old', 'topic')]);
    renderHook(() => useHomeStore((s) => s.useFetchRecents)(true, 10), { wrapper });
    await waitFor(() => expect(recentService.getAll).toHaveBeenCalledTimes(1));

    await act(() => useHomeStore.getState().touchRecentTopic('tpc_new'));
    await act(async () => first.resolve([item('old', 'Old', 'topic')]));

    expect(sidebarIds()).toEqual(['tpc_new', 'old']);
  });

  it('shows a generated title without waiting for the refetch', async () => {
    await load([item('a', 'Raw prompt', 'topic')]);
    vi.mocked(recentService.getAll).mockReturnValue(new Promise(() => {}));
    act(() => void useHomeStore.getState().syncRecentTopicTitle('a', 'Trip plan'));

    expect(titleOf(SIDEBAR, 'topic:a')).toBe('Trip plan');
  });
});

describe('docs home list replica', () => {
  it('paints the persisted rows before the network answers', async () => {
    await docsHomeListResource.storage!.set(
      { queryKey: 'recent', scope },
      {
        data: [
          {
            createdAt: new Date(0),
            fileType: 'custom/document',
            id: 'p1',
            knowledgeBaseIds: [],
            kind: 'page',
            name: 'Cached page',
            updatedAt: new Date(0),
          },
        ],
        updatedAt: 1,
      },
    );

    const { result } = renderHook(() => useHomeStore((s) => s.useFetchDocsHome)('recent'), {
      wrapper,
    });

    await waitFor(() =>
      expect(homeRecentSelectors.docsHome('recent')(useHomeStore.getState())?.[0].name).toBe(
        'Cached page',
      ),
    );
    expect(result.current.isValidating).toBe(true);
  });

  it('keeps each tab in its own entry', async () => {
    vi.mocked(fileService.getDocsHomeItems).mockImplementation(async (tab) => [
      homeItem(`row-${tab}`),
    ]);

    renderHook(
      () => {
        useHomeStore((s) => s.useFetchDocsHome)('mine');
        useHomeStore((s) => s.useFetchDocsHome)('shared');
      },
      { wrapper },
    );

    await waitFor(() => {
      const state = useHomeStore.getState();
      expect(homeRecentSelectors.docsHome('mine')(state)?.[0].id).toBe('row-mine');
      expect(homeRecentSelectors.docsHome('shared')(state)?.[0].id).toBe('row-shared');
    });
  });

  it('keeps a filtered list apart from the whole tab', async () => {
    vi.mocked(fileService.getDocsHomeItems).mockImplementation(async (_tab, _limit, filter) => [
      homeItem(filter?.creatorAgentId === null ? 'by-me' : (filter?.creatorAgentId ?? 'any')),
    ]);

    renderHook(
      () => {
        useHomeStore((s) => s.useFetchDocsHome)('recent');
        useHomeStore((s) => s.useFetchDocsHome)('recent', true, { creatorAgentId: 'agent-1' });
        useHomeStore((s) => s.useFetchDocsHome)('recent', true, { creatorAgentId: null });
      },
      { wrapper },
    );

    const { docsHome } = homeRecentSelectors;
    await waitFor(() => {
      const state = useHomeStore.getState();
      expect(docsHome('recent')(state)?.[0].id).toBe('any');
      expect(docsHome('recent', { creatorAgentId: 'agent-1' })(state)?.[0].id).toBe('agent-1');
      expect(docsHome('recent', { creatorAgentId: null })(state)?.[0].id).toBe('by-me');
    });
  });

  it('persists slim rows with kind, location and owner', async () => {
    vi.mocked(fileService.getDocsHomeItems).mockResolvedValue([
      homeItem('p1'),
      homeItem('f1', 'file'),
    ]);

    renderHook(() => useHomeStore((s) => s.useFetchDocsHome)('recent'), { wrapper });

    await waitFor(async () =>
      expect((await storedRow(docsHomeListResource, 'recent'))?.data).toEqual([
        {
          createdAt: new Date(0),
          creatorAgent: null,
          emoji: '📄',
          fileType: 'custom/document',
          id: 'p1',
          knowledgeBaseIds: ['kb-1'],
          kind: 'page',
          name: 'p1',
          owner: { avatar: null, id: 'user-1', name: 'Ada' },
          updatedAt: new Date(0),
          userId: 'user-1',
        },
        expect.objectContaining({ id: 'f1', kind: 'file' }),
      ]),
    );
    expect(JSON.stringify(localStorage)).not.toContain('heavy');
  });

  it("never paints another workspace's rows", async () => {
    await docsHomeListResource.storage!.set(
      { queryKey: 'recent', scope: `${scope}-other-workspace` },
      {
        data: [
          {
            createdAt: new Date(0),
            fileType: 'image/png',
            id: 'x',
            knowledgeBaseIds: [],
            kind: 'file',
            name: 'Theirs',
            updatedAt: new Date(0),
          },
        ],
        updatedAt: 1,
      },
    );

    const { result } = renderHook(() => useHomeStore((s) => s.useFetchDocsHome)('recent'), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isHydrated).toBe(true));
    expect(homeRecentSelectors.docsHome('recent')(useHomeStore.getState())).toBeUndefined();
  });
});

describe('Activity hide and reveal deduping', () => {
  const flushAnimationFrame = () =>
    new Promise<void>((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 20));
    });

  it('dedupes sidebar recents revalidation on reveal', async () => {
    const getAll = vi.spyOn(recentService, 'getAll').mockResolvedValue([item('a', 'One')]);
    const cache = new Map();
    let latest = { isValidating: false };

    const Probe = () => {
      latest = useHomeStore((s) => s.useFetchRecents)(true, 10);
      return null;
    };
    const renderTree = (visible: boolean) =>
      createElement(
        SWRConfig,
        { value: { dedupingInterval: 0, provider: () => cache } },
        createElement(MutateBridge),
        createElement(Activity, {
          children: createElement(Probe),
          mode: visible ? 'visible' : 'hidden',
        }),
      );

    const { rerender } = render(renderTree(true));
    await waitFor(() => expect(getAll).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(latest.isValidating).toBe(false));

    rerender(renderTree(false));
    rerender(renderTree(true));
    await act(() => flushAnimationFrame());

    expect(getAll).toHaveBeenCalledTimes(1);
    expect(latest.isValidating).toBe(false);
  });

  it('dedupes Docs home tab revalidation on reveal and still refetches after hidden invalidation', async () => {
    const getDocsHome = vi
      .mocked(fileService.getDocsHomeItems)
      .mockResolvedValue([homeItem('doc-1')]);
    const cache = new Map();
    let latest = { isValidating: false };

    const Probe = () => {
      latest = useHomeStore((s) => s.useFetchDocsHome)('recent', true);
      return null;
    };
    const renderTree = (visible: boolean) =>
      createElement(
        SWRConfig,
        { value: { dedupingInterval: 0, provider: () => cache } },
        createElement(MutateBridge),
        createElement(Activity, {
          children: createElement(Probe),
          mode: visible ? 'visible' : 'hidden',
        }),
      );

    const { rerender } = render(renderTree(true));
    await waitFor(() => expect(getDocsHome).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(latest.isValidating).toBe(false));

    rerender(renderTree(false));
    rerender(renderTree(true));
    await act(() => flushAnimationFrame());

    expect(getDocsHome).toHaveBeenCalledTimes(1);
    expect(latest.isValidating).toBe(false);

    rerender(renderTree(false));
    await act(() => useHomeStore.getState().refreshDocsHome());
    rerender(renderTree(true));

    await waitFor(() => expect(getDocsHome).toHaveBeenCalledTimes(2));
  });

  it('invalidates Docs home cache when renaming a document from recents while hidden', async () => {
    vi.spyOn(documentService, 'updateDocument').mockResolvedValue({} as never);
    const getDocsHome = vi
      .spyOn(fileService, 'getDocsHomeItems')
      .mockResolvedValueOnce([homeItem('doc-1')])
      .mockResolvedValueOnce([{ ...homeItem('doc-1'), name: 'Renamed Doc' }]);
    const cache = new Map();
    let latest = { isValidating: false };

    const Probe = () => {
      latest = useHomeStore((s) => s.useFetchDocsHome)('recent', true);
      return null;
    };
    const renderTree = (visible: boolean) =>
      createElement(
        SWRConfig,
        { value: { dedupingInterval: 0, provider: () => cache } },
        createElement(MutateBridge),
        createElement(Activity, {
          children: createElement(Probe),
          mode: visible ? 'visible' : 'hidden',
        }),
      );

    const { rerender } = render(renderTree(true));
    await waitFor(() => expect(getDocsHome).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(latest.isValidating).toBe(false));

    rerender(renderTree(false));
    await act(() =>
      useHomeStore.getState().renameRecent({ id: 'doc-1', title: 'Renamed Doc', type: 'document' }),
    );
    rerender(renderTree(true));

    await waitFor(() => expect(getDocsHome).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(homeRecentSelectors.docsHome('recent')(useHomeStore.getState())?.[0]?.name).toBe(
        'Renamed Doc',
      ),
    );
  });

  it('invalidates Docs home cache when a document target is revalidated while hidden (e.g. delete)', async () => {
    const getDocsHome = vi
      .spyOn(fileService, 'getDocsHomeItems')
      .mockResolvedValueOnce([homeItem('doc-1')])
      .mockResolvedValueOnce([]);
    const cache = new Map();
    let latest = { isValidating: false };

    const Probe = () => {
      latest = useHomeStore((s) => s.useFetchDocsHome)('recent', true);
      return null;
    };
    const renderTree = (visible: boolean) =>
      createElement(
        SWRConfig,
        { value: { dedupingInterval: 0, provider: () => cache } },
        createElement(MutateBridge),
        createElement(Activity, {
          children: createElement(Probe),
          mode: visible ? 'visible' : 'hidden',
        }),
      );

    const { rerender } = render(renderTree(true));
    await waitFor(() => expect(getDocsHome).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(latest.isValidating).toBe(false));

    rerender(renderTree(false));
    await act(() => useHomeStore.getState().revalidateRecentTarget('document'));
    rerender(renderTree(true));

    await waitFor(() => expect(getDocsHome).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(homeRecentSelectors.docsHome('recent')(useHomeStore.getState())).toEqual([]),
    );
  });
});

describe('changing a topic from elsewhere', () => {
  const pinnedOf = (queryKey: string) =>
    homeRecentSelectors.item(queryKey, 'topic:a')(useHomeStore.getState())?.favorite;

  it('pins the row in every loaded query before the server answers', async () => {
    await load([item('a', 'A', 'topic')], [item('a', 'A', 'topic')]);
    const write = deferred<void>();

    let pinning!: Promise<void>;
    act(() => {
      pinning = useHomeStore
        .getState()
        .changeRecentTopic('a', { favorite: true }, () => write.promise);
    });

    expect(pinnedOf(SIDEBAR)).toBe(true);
    expect(pinnedOf(DRAWER)).toBe(true);
    await act(async () => {
      write.resolve();
      await pinning;
    });
  });

  it('puts a removed row back when the server refuses', async () => {
    await load([item('a', 'A', 'topic'), item('b', 'B', 'topic')]);
    const write = deferred<void>();

    let removal!: Promise<unknown>;
    act(() => {
      removal = useHomeStore
        .getState()
        .changeRecentTopic('a', 'remove', () => write.promise)
        .catch((error: Error) => error.message);
    });
    expect(titleOf(SIDEBAR, 'topic:a')).toBeUndefined();

    await act(async () => {
      write.reject(new Error('refused'));
      await removal;
    });
    await expect(removal).resolves.toBe('refused');
    expect(titleOf(SIDEBAR, 'topic:a')).toBe('A');
  });

  it('still writes when no recents query holds the topic', async () => {
    const run = vi.fn(async () => 'done');

    await expect(useHomeStore.getState().changeRecentTopic('a', 'remove', run)).resolves.toBe(
      'done',
    );
    expect(run).toHaveBeenCalledOnce();
  });
});
