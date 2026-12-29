import { act, render, renderHook, waitFor } from '@testing-library/react';
import { Activity, createElement } from 'react';
import { SWRConfig } from 'swr';
import type { Mock } from 'vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cacheScope, REPLICA_INDEX_KEY } from '@/libs/replica';
import { mutate } from '@/libs/swr';
import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import type { ChatTopic } from '@/types/topic';

import { useChatStore } from '../../../store';
import { topicListResource } from '../projection';
import { setupTopicActions, topicListSyncKey } from './testSetup';

vi.mock('@lobehub/ui', async (importOriginal) =>
  (await import('./testUtils')).mockUi(importOriginal),
);
vi.mock('@/libs/swr', async () => (await import('./testUtils')).mockScopedSwr());
vi.mock('swr', async () => (await import('./testUtils')).mockSwr());
vi.mock('@/services/topic', async () => (await import('./testUtils')).mockTopics());
vi.mock('@/services/message', async () => (await import('./testUtils')).mockMessages());
vi.mock('i18next', async () => (await import('./testUtils')).mockI18n());

setupTopicActions();

describe('topic action', () => {
  describe('refreshTopic', () => {
    afterEach(() => {
      // 在每个测试用例开始前恢复到实际的 SWR 实现
      vi.resetAllMocks();
    });

    it('should call mutate to refresh topics', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-session-id';

      act(() => {
        useChatStore.setState({ activeAgentId });
      });
      // Mock the mutate function to resolve immediately

      await act(async () => {
        await result.current.refreshTopic();
      });

      // Check if mutate has been called with a matcher function
      expect(mutate).toHaveBeenCalledWith(expect.any(Function));

      // Verify the matcher function works correctly (local-first sync keys)
      const matcherFn = (mutate as Mock).mock.calls[0][0];
      const containerKey = `agent_${activeAgentId}`;

      // Should match key with correct containerKey
      expect(matcherFn(topicListSyncKey(containerKey))).toBe(true);
      // Should not match key with different containerKey
      expect(matcherFn(topicListSyncKey('agent_other-id'))).toBe(false);
      // Should not match another identity's sync key
      expect(matcherFn(topicListSyncKey(containerKey, 'other-user:personal'))).toBe(false);
      // The legacy SWR-persisted key is gone
      expect(matcherFn(['topic:list', containerKey, { isInbox: false, pageSize: 20 }])).toBe(false);
      // Should not match non-array keys
      expect(matcherFn('some-string')).toBe(false);
      // Should not match keys with wrong prefix
      expect(matcherFn(['OTHER_KEY', containerKey, {}])).toBe(false);
    });

    it('should handle errors during refreshing topics', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-session-id';

      act(() => {
        useChatStore.setState({ activeAgentId });
      });
      // Mock the mutate function to throw an error
      // 设置模拟错误
      (mutate as Mock).mockImplementation(() => {
        throw new Error('Mutate error');
      });

      await act(async () => {
        await expect(result.current.refreshTopic()).rejects.toThrow('Mutate error');
      });

      // 确保恢复 mutate 的模拟，以免影响其他测试
      (mutate as Mock).mockReset();
    });

    // Additional tests for refreshTopic can be added here...
  });

  describe('useFetchTopicDetail', () => {
    // Regression: an archived (completed) topic is excluded from the sidebar
    // list fetch, so the active topic vanished from topicDataMap and the
    // header degraded to the "new topic" placeholder. The by-id detail fetch
    // caches the row in topicDetailMap, which currentActiveTopic falls back to.
    it('caches the fetched topic in topicDetailMap', async () => {
      const archived = { id: 'archived-topic', status: 'completed', title: 'Archived Topic' };
      (topicService.getTopicDetail as Mock).mockResolvedValue(archived);

      renderHook(() => useChatStore().useFetchTopicDetail('archived-topic'));

      await waitFor(() => {
        expect(useChatStore.getState().topicDetailMap['archived-topic']).toEqual(archived);
      });
    });

    it('does not fetch when no topic id is given', () => {
      renderHook(() => useChatStore().useFetchTopicDetail(undefined));
      expect(topicService.getTopicDetail).not.toHaveBeenCalled();
    });
  });

  describe('useFetchTopics', () => {
    it('should fetch topics for a given session id', async () => {
      const sessionId = 'test-session-id';
      const topics = [{ id: 'topic-id', title: 'Test Topic' }];

      // Mock the topicService.getTopics to resolve with paginated result
      (topicService.getTopics as Mock).mockResolvedValue({ items: topics, total: topics.length });

      // Use the hook with the session id
      const { result } = renderHook(() =>
        useChatStore().useFetchTopics(true, { agentId: sessionId }),
      );

      // Data is read from the store, never from the fetch hook.
      await waitFor(() => {
        expect(
          useChatStore.getState().topicDataMap[topicMapKey({ agentId: sessionId })]?.items,
        ).toEqual(topics);
      });
      expect(result.current).not.toHaveProperty('data');
    });

    it('dedupes topic list revalidation across Activity hide and reveal', async () => {
      const agentId = 'activity-dedupe-agent';
      const getTopics = (topicService.getTopics as Mock).mockResolvedValue({
        items: [{ id: 'topic-1', title: 'One' }],
        total: 1,
      });
      const cache = new Map();
      let latest = { isValidating: false };

      const Probe = () => {
        latest = useChatStore().useFetchTopics(true, { agentId });
        return null;
      };
      const renderTree = (visible: boolean) =>
        createElement(
          SWRConfig,
          { value: { dedupingInterval: 0, provider: () => cache } },
          createElement(Activity, {
            children: createElement(Probe),
            mode: visible ? 'visible' : 'hidden',
          }),
        );

      const { rerender } = render(renderTree(true));
      await waitFor(() => expect(getTopics).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(latest.isValidating).toBe(false));

      rerender(renderTree(false));
      rerender(renderTree(true));
      await act(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => setTimeout(resolve, 20));
          }),
      );

      expect(getTopics).toHaveBeenCalledTimes(1);
      expect(latest.isValidating).toBe(false);
    });

    it('revalidates a shared-slot topic list when switching filters A -> B -> A inside the dedupe window', async () => {
      const agentId = 'filter-switch-agent';
      const filterA = { agentId, excludeTriggers: ['cron'] };
      const filterB = { agentId, includeTriggers: ['cron'] };
      const topicsA = [{ id: 'topic-a', title: 'Manual Topic' }] as ChatTopic[];
      const topicsB = [{ id: 'topic-b', title: 'Cron Topic' }] as ChatTopic[];

      const getTopics = (topicService.getTopics as Mock).mockImplementation(
        async (params: { includeTriggers?: string[] }) =>
          params.includeTriggers?.includes('cron')
            ? { items: topicsB, total: 1 }
            : { items: topicsA, total: 1 },
      );
      const cache = new Map();
      let latest = { isValidating: false };

      const Probe = ({ filter }: { filter: typeof filterA | typeof filterB }) => {
        latest = useChatStore().useFetchTopics(true, filter);
        return null;
      };
      const renderTree = (filter: typeof filterA | typeof filterB, visible = true) =>
        createElement(
          SWRConfig,
          { value: { dedupingInterval: 0, provider: () => cache } },
          createElement(Activity, {
            children: createElement(Probe, { filter }),
            mode: visible ? 'visible' : 'hidden',
          }),
        );

      const containerKey = topicMapKey({ agentId });
      const { rerender } = render(renderTree(filterA));
      await waitFor(() =>
        expect(useChatStore.getState().topicDataMap[containerKey]?.items).toEqual(topicsA),
      );
      await waitFor(() => expect(latest.isValidating).toBe(false));
      expect(getTopics).toHaveBeenCalledTimes(1);

      // Switch to filter B: fresh query fetches once (no duplicate revalidate).
      rerender(renderTree(filterB));
      await waitFor(() =>
        expect(useChatStore.getState().topicDataMap[containerKey]?.items).toEqual(topicsB),
      );
      await waitFor(() => expect(latest.isValidating).toBe(false));
      expect(getTopics).toHaveBeenCalledTimes(2);

      // Switch back to filter A within the dedupe window: slot holds B, so A must revalidate.
      rerender(renderTree(filterA));
      await waitFor(() =>
        expect(useChatStore.getState().topicDataMap[containerKey]?.items).toEqual(topicsA),
      );
      await waitFor(() => expect(latest.isValidating).toBe(false));
      expect(getTopics).toHaveBeenCalledTimes(3);

      // Hiding and revealing while staying on A still dedupes.
      rerender(renderTree(filterA, false));
      rerender(renderTree(filterA, true));
      await act(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => setTimeout(resolve, 20));
          }),
      );
      expect(getTopics).toHaveBeenCalledTimes(3);
    });

    describe('unread message prefetch', () => {
      // Regression: unread prefetch used to live only in the sidebar item's
      // mount effect, so topics in collapsed groups / outside the virtualized
      // viewport were never warmed — first click rendered the creation-time
      // seed (first message only) until the switch revalidation landed.

      it('prefetches messages for topics that flip to unread in a refetch', async () => {
        const agentId = 'unread-flip-agent';
        const prefetchMessages = vi.fn();
        act(() => {
          useChatStore.setState({
            prefetchMessages,
            topicDataMap: {
              [topicMapKey({ agentId })]: {
                currentPage: 0,
                hasMore: false,
                isInbox: false,
                items: [{ id: 'tpc-flip', status: 'running', title: 'Running' }] as ChatTopic[],
                pageSize: 20,
                total: 1,
              },
            },
          });
        });
        (topicService.getTopics as Mock).mockResolvedValue({
          items: [{ id: 'tpc-flip', status: 'unread', title: 'Done' }],
          total: 1,
        });

        renderHook(() => useChatStore().useFetchTopics(true, { agentId }));

        await waitFor(() => {
          expect(prefetchMessages).toHaveBeenCalledWith({
            agentId,
            scope: 'main',
            topicId: 'tpc-flip',
          });
        });
      });

      it('sweeps already-unread topics on the first list load (app-closed runs)', async () => {
        const agentId = 'unread-boot-agent';
        const prefetchMessages = vi.fn();
        act(() => {
          useChatStore.setState({ prefetchMessages });
        });
        (topicService.getTopics as Mock).mockResolvedValue({
          items: [
            { id: 'tpc-a', status: 'unread', title: 'A' },
            { id: 'tpc-b', status: null, title: 'B' },
            { id: 'tpc-c', status: 'unread', title: 'C' },
          ],
          total: 3,
        });

        renderHook(() => useChatStore().useFetchTopics(true, { agentId }));

        await waitFor(() => {
          expect(prefetchMessages).toHaveBeenCalledTimes(2);
        });
        expect(prefetchMessages).toHaveBeenCalledWith({ agentId, scope: 'main', topicId: 'tpc-a' });
        expect(prefetchMessages).toHaveBeenCalledWith({ agentId, scope: 'main', topicId: 'tpc-c' });
      });

      it('does not re-prefetch topics that were already unread, and caps the fan-out', async () => {
        const agentId = 'unread-cap-agent';
        const prefetchMessages = vi.fn();
        const alreadyUnread = { id: 'tpc-old', status: 'unread', title: 'Old' } as ChatTopic;
        act(() => {
          useChatStore.setState({
            prefetchMessages,
            topicDataMap: {
              [topicMapKey({ agentId })]: {
                currentPage: 0,
                hasMore: false,
                isInbox: false,
                items: [alreadyUnread],
                pageSize: 20,
                total: 1,
              },
            },
          });
        });
        // 1 already-unread + 7 fresh flips → only 5 (the cap) prefetch, none for tpc-old
        (topicService.getTopics as Mock).mockResolvedValue({
          items: [
            alreadyUnread,
            ...Array.from({ length: 7 }, (_, index) => ({
              id: `tpc-new-${index}`,
              status: 'unread',
              title: `New ${index}`,
            })),
          ],
          total: 8,
        });

        renderHook(() => useChatStore().useFetchTopics(true, { agentId }));

        await waitFor(() => {
          expect(prefetchMessages).toHaveBeenCalledTimes(5);
        });
        expect(prefetchMessages).not.toHaveBeenCalledWith(
          expect.objectContaining({ topicId: 'tpc-old' }),
        );
      });

      it('skips group topic lists (message buckets are not representable)', async () => {
        const prefetchMessages = vi.fn();
        act(() => {
          useChatStore.setState({ prefetchMessages });
        });
        (topicService.getTopics as Mock).mockResolvedValue({
          items: [{ id: 'tpc-group', status: 'unread', title: 'G' }],
          total: 1,
        });

        renderHook(() => useChatStore().useFetchTopics(true, { groupId: 'grp-1' }));

        await waitFor(() => {
          expect(
            useChatStore.getState().topicDataMap[topicMapKey({ groupId: 'grp-1' })]?.items,
          ).toBeDefined();
        });
        expect(prefetchMessages).not.toHaveBeenCalled();
      });
    });

    it('should preserve expanded topic list when first page revalidates after deletion', async () => {
      const agentId = 'expanded-delete-agent';
      const pageSize = 20;
      const currentTopics = [
        ...Array.from({ length: 19 }, (_, index) => ({
          id: `topic-${index + 1}`,
          title: `Topic ${index + 1}`,
        })),
        ...Array.from({ length: 20 }, (_, index) => ({
          id: `topic-${index + 21}`,
          title: `Topic ${index + 21}`,
        })),
      ] as ChatTopic[];
      const refreshedFirstPage = [
        ...Array.from({ length: 19 }, (_, index) => ({
          id: `topic-${index + 1}`,
          title: `Topic ${index + 1}`,
        })),
        { id: 'topic-21', title: 'Topic 21' },
      ];

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          topicDataMap: {
            [topicMapKey({ agentId })]: {
              currentPage: 1,
              excludeTriggers: ['cron', 'eval'],
              hasMore: true,
              isInbox: false,
              items: currentTopics,
              pageSize,
              total: 59,
            },
          },
        });
      });

      (topicService.getTopics as Mock).mockResolvedValue({
        items: refreshedFirstPage,
        total: 59,
      });

      const useFetchTopics = useChatStore.getState().useFetchTopics;

      renderHook(() =>
        useFetchTopics(true, { agentId, excludeTriggers: ['cron', 'eval'], pageSize }),
      );

      await waitFor(() => {
        const topicData = useChatStore.getState().topicDataMap[topicMapKey({ agentId })];

        expect(topicData).toMatchObject({
          currentPage: 1,
          hasMore: true,
          total: 59,
        });
        expect(topicData.items).toHaveLength(39);
        expect(topicData.items.map((topic) => topic.id)).toEqual([
          ...Array.from({ length: 19 }, (_, index) => `topic-${index + 1}`),
          ...Array.from({ length: 20 }, (_, index) => `topic-${index + 21}`),
        ]);
      });
    });

    it('should preserve expanded topic list when first page reorders after favorite refresh', async () => {
      const agentId = 'favorite-agent';
      const pageSize = 20;
      const currentTopics = Array.from({ length: 40 }, (_, index) => ({
        favorite: index === 34,
        id: `topic-${index + 1}`,
        title: `Topic ${index + 1}`,
      })) as ChatTopic[];
      const refreshedFirstPage = [
        { favorite: true, id: 'topic-35', title: 'Topic 35' },
        ...Array.from({ length: 19 }, (_, index) => ({
          favorite: false,
          id: `topic-${index + 1}`,
          title: `Topic ${index + 1}`,
        })),
      ];

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          topicDataMap: {
            [topicMapKey({ agentId })]: {
              currentPage: 1,
              excludeTriggers: ['cron', 'eval'],
              hasMore: true,
              isInbox: false,
              items: currentTopics,
              pageSize,
              total: 60,
            },
          },
        });
      });

      (topicService.getTopics as Mock).mockResolvedValue({
        items: refreshedFirstPage,
        total: 60,
      });

      const useFetchTopics = useChatStore.getState().useFetchTopics;
      renderHook(() =>
        useFetchTopics(true, { agentId, excludeTriggers: ['cron', 'eval'], pageSize }),
      );

      await waitFor(() => {
        const topicData = useChatStore.getState().topicDataMap[topicMapKey({ agentId })];

        expect(topicData).toMatchObject({
          currentPage: 1,
          hasMore: true,
          total: 60,
        });
        expect(topicData.items).toHaveLength(40);
        expect(topicData.items[0].id).toBe('topic-35');
        expect(topicData.items.some((topic) => topic.id === 'topic-40')).toBe(true);
      });
    });

    it('should reset expanded pagination when excludeTriggers changes for the same agent', async () => {
      const agentId = 'filtered-agent';
      const pageSize = 20;
      const currentTopics = Array.from({ length: 40 }, (_, index) => ({
        id: `topic-${index + 1}`,
        title: `Topic ${index + 1}`,
      })) as ChatTopic[];
      const refreshedTopics = Array.from({ length: 20 }, (_, index) => ({
        id: `new-topic-${index + 1}`,
        title: `New Topic ${index + 1}`,
      }));

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          topicDataMap: {
            [topicMapKey({ agentId })]: {
              currentPage: 1,
              excludeTriggers: ['cron', 'eval'],
              hasMore: true,
              isInbox: false,
              items: currentTopics,
              pageSize,
              total: 60,
            },
          },
        });
      });

      (topicService.getTopics as Mock).mockResolvedValue({
        items: refreshedTopics,
        total: 20,
      });

      const useFetchTopics = useChatStore.getState().useFetchTopics;
      renderHook(() => useFetchTopics(true, { agentId, excludeTriggers: ['cron'], pageSize }));

      await waitFor(() => {
        const topicData = useChatStore.getState().topicDataMap[topicMapKey({ agentId })];

        expect(topicData).toMatchObject({
          currentPage: 0,
          excludeTriggers: ['cron'],
          hasMore: false,
          total: 20,
        });
        expect(topicData.items).toEqual(refreshedTopics);
      });
    });

    it('should reset expanded pagination when excludeStatuses changes for the same agent', async () => {
      const agentId = 'status-filtered-agent';
      const pageSize = 20;
      const currentTopics = Array.from({ length: 40 }, (_, index) => ({
        id: `topic-${index + 1}`,
        title: `Topic ${index + 1}`,
      })) as ChatTopic[];
      const refreshedTopics = Array.from({ length: 20 }, (_, index) => ({
        id: `active-topic-${index + 1}`,
        title: `Active Topic ${index + 1}`,
      }));

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          topicDataMap: {
            [topicMapKey({ agentId })]: {
              currentPage: 1,
              excludeStatuses: ['completed', 'archived'],
              hasMore: true,
              isInbox: false,
              items: currentTopics,
              pageSize,
              total: 60,
            },
          },
        });
      });

      (topicService.getTopics as Mock).mockResolvedValue({
        items: refreshedTopics,
        total: 20,
      });

      const useFetchTopics = useChatStore.getState().useFetchTopics;
      renderHook(() => useFetchTopics(true, { agentId, excludeStatuses: ['completed'], pageSize }));

      await waitFor(() => {
        const topicData = useChatStore.getState().topicDataMap[topicMapKey({ agentId })];

        expect(topicData).toMatchObject({
          currentPage: 0,
          excludeStatuses: ['completed'],
          hasMore: false,
          total: 20,
        });
        expect(topicData.items).toEqual(refreshedTopics);
      });
    });
  });
  describe('useSearchTopics', () => {
    it('should search topics with the given keywords', async () => {
      const keywords = 'search-term';
      const searchResults = [{ id: 'searched-topic-id', title: 'Searched Topic' }];

      // Mock the topicService.searchTopics to resolve with search results
      (topicService.searchTopics as Mock).mockResolvedValue(searchResults);

      // Use the hook with the keywords
      const { result } = renderHook(() => useChatStore().useSearchTopics(keywords, {}));

      // Wait for the hook to resolve and update the state
      await waitFor(() => {
        expect(result.current.data).toEqual(searchResults);
      });
    });
  });

  describe('persisted topic-list projection', () => {
    const setupBucket = (agentId: string) => {
      const containerKey = topicMapKey({ agentId });
      const { result } = renderHook(() => useChatStore());

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          topicDataMap: {
            [containerKey]: {
              currentPage: 0,
              hasMore: false,
              isLoadingMore: false,
              items: [{ id: 'topic-1', status: 'running', title: 'Topic 1' }] as ChatTopic[],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });
      vi.spyOn(cacheScope, 'canPersist').mockReturnValue(true);
      const set = vi.spyOn(topicListResource.storage!, 'set').mockResolvedValue();
      // Data rows only: the per-scope index of persisted rows is bookkeeping.
      const persisted = () => set.mock.calls.filter(([key]) => key.queryKey !== REPLICA_INDEX_KEY);

      return { containerKey, persisted, result };
    };

    it('persists a run-end status patch so a reload does not repaint the spinner', async () => {
      const { containerKey, persisted, result } = setupBucket('agent-write-through');

      act(() => {
        result.current.internal_dispatchTopic({
          id: 'topic-1',
          type: 'updateTopic',
          value: { status: 'unread' },
        });
      });

      await waitFor(() => expect(persisted()).toHaveLength(1));
      const [key, projection] = persisted()[0];
      expect(key.queryKey).toBe(containerKey);
      expect(projection.data.items).toMatchObject([{ id: 'topic-1', status: 'unread' }]);
      // Transient paging flags never reach storage.
      expect(projection.data).not.toHaveProperty('isLoadingMore');
    });

    it('does not persist client-only optimistic rows', async () => {
      const { persisted, result } = setupBucket('agent-write-through-add');

      act(() => {
        result.current.internal_dispatchTopic({
          optimistic: true,
          type: 'addTopic',
          value: { id: 'topic-optimistic', title: 'New' },
        });
      });
      expect(persisted()).toHaveLength(0);

      // A later confirmed patch persists the bucket without the placeholder.
      act(() => {
        result.current.internal_dispatchTopic({
          id: 'topic-1',
          type: 'updateTopic',
          value: { status: 'unread' },
        });
      });
      await waitFor(() => expect(persisted()).toHaveLength(1));
      expect(persisted()[0][1].data.items.map((item: ChatTopic) => item.id)).toEqual(['topic-1']);
    });

    it('does not create a bucket when patching an unloaded container', () => {
      const { result } = setupBucket('agent-loaded');

      act(() => {
        result.current.internal_dispatchTopic({
          agentId: 'agent-not-loaded',
          id: 'topic-x',
          type: 'updateTopic',
          value: { status: 'unread' },
        });
      });

      expect(
        useChatStore.getState().topicDataMap[topicMapKey({ agentId: 'agent-not-loaded' })],
      ).toBeUndefined();
    });
  });

  describe('loadMoreAgentTopicsView', () => {
    it('records a pagination error without clearing existing topics or hasMore', async () => {
      const { result } = renderHook(() => useChatStore());
      const agentId = 'agent-1';
      const key = topicMapKey({ agentId });
      const topics = [
        { id: 'topic-1', title: 'Topic 1' },
        { id: 'topic-2', title: 'Topic 2' },
      ] as ChatTopic[];
      const error = new Error('load more failed');

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          agentTopicsViewMap: {
            [key]: {
              currentPage: 0,
              hasMore: true,
              isLoadingMore: false,
              items: topics,
              pageSize: 2,
              total: 4,
              withDetails: true,
            },
          },
        });
      });

      (topicService.getTopics as Mock).mockRejectedValueOnce(error);

      await act(async () => {
        await result.current.loadMoreAgentTopicsView();
      });

      const topicData = useChatStore.getState().agentTopicsViewMap[key];
      expect(topicService.getTopics).toHaveBeenCalledWith({
        agentId,
        current: 1,
        pageSize: 2,
        withDetails: true,
      });
      expect(topicData.items).toEqual(topics);
      expect(topicData.hasMore).toBe(true);
      expect(topicData.isLoadingMore).toBe(false);
      expect(topicData.loadMoreError).toBe(error);
    });

    it('clears a stale pagination error after retry succeeds', async () => {
      const { result } = renderHook(() => useChatStore());
      const agentId = 'agent-1';
      const key = topicMapKey({ agentId });

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          agentTopicsViewMap: {
            [key]: {
              currentPage: 0,
              hasMore: true,
              isLoadingMore: false,
              items: [{ id: 'topic-1', title: 'Topic 1' } as ChatTopic],
              loadMoreError: new Error('previous failure'),
              pageSize: 1,
              total: 2,
            },
          },
        });
      });

      (topicService.getTopics as Mock).mockResolvedValueOnce({
        items: [{ id: 'topic-2', title: 'Topic 2' }],
        total: 2,
      });

      await act(async () => {
        await result.current.loadMoreAgentTopicsView();
      });

      const topicData = useChatStore.getState().agentTopicsViewMap[key];
      expect(topicData.items.map((item) => item.id)).toEqual(['topic-1', 'topic-2']);
      expect(topicData.currentPage).toBe(1);
      expect(topicData.hasMore).toBe(false);
      expect(topicData.isLoadingMore).toBe(false);
      expect(topicData.loadMoreError).toBeUndefined();
    });
  });

  describe('optimistic topic preservation across refetches', () => {
    const agentId = 'agent-1';
    const key = topicMapKey({ agentId });
    // The placeholder carries a real `tpc_…` id (the server is asked to honour
    // it), so nothing about the string marks it as client-only.
    const optimisticId = 'tpc_clientMinted1';

    const seedOptimisticRow = (result: { current: ReturnType<typeof useChatStore.getState> }) => {
      act(() => {
        useChatStore.setState({ activeAgentId: agentId, topicDataMap: {} });
      });
      act(() => {
        result.current.internal_dispatchTopic({
          agentId,
          optimistic: true,
          type: 'addTopic',
          value: { id: optimisticId, sessionId: agentId, title: '第一条消息' },
        });
      });
    };

    // A refetch triggered mid-send (fire-and-forget refreshTopic, SWR focus
    // revalidate) returns a list that cannot contain the placeholder yet. In
    // gateway mode it never will: the server mints its own id there.
    const serverList = [
      { createdAt: Date.now(), favorite: false, id: 'tpc_serverOther1', title: '别的话题' },
    ] as ChatTopic[];

    it('should keep a client-minted optimistic row when a refetch lands mid-send', () => {
      const { result } = renderHook(() => useChatStore());
      seedOptimisticRow(result);

      act(() => {
        result.current.internal_updateTopics(agentId, {
          items: serverList,
          pageSize: 20,
          total: 1,
        });
      });

      const ids = result.current.topicDataMap[key].items.map((item) => item.id);
      // Dropping it here makes the sidebar row and its loading spinner vanish,
      // and leaves replaceTopicId with nothing to reconcile the row's data onto.
      expect(ids).toContain(optimisticId);
      expect(ids).toEqual([optimisticId, 'tpc_serverOther1']);
    });

    it('should stop preserving the row once the server id is known', () => {
      const { result } = renderHook(() => useChatStore());
      seedOptimisticRow(result);

      act(() => {
        result.current.internal_replaceTopicId({
          agentId,
          nextId: 'tpc_serverReal01',
          previousId: optimisticId,
        });
      });

      act(() => {
        result.current.internal_updateTopics(agentId, {
          items: serverList,
          pageSize: 20,
          total: 1,
        });
      });

      // No longer client-only, so a later refetch is authoritative — otherwise a
      // resolved row would be pinned to the sidebar forever.
      const ids = result.current.topicDataMap[key].items.map((item) => item.id);
      expect(ids).not.toContain(optimisticId);
      expect(ids).toEqual(['tpc_serverOther1']);
    });

    it('should stop preserving the row after a rollback', () => {
      const { result } = renderHook(() => useChatStore());
      seedOptimisticRow(result);

      act(() => {
        result.current.internal_dispatchTopic({ agentId, id: optimisticId, type: 'deleteTopic' });
      });

      act(() => {
        result.current.internal_updateTopics(agentId, {
          items: serverList,
          pageSize: 20,
          total: 1,
        });
      });

      const ids = result.current.topicDataMap[key].items.map((item) => item.id);
      expect(ids).not.toContain(optimisticId);
    });
  });

  describe('internal_updateTopics', () => {
    it('should preserve excludeStatuses/excludeTriggers from existing topicDataMap entry', () => {
      const agentId = 'agent-1';
      const key = topicMapKey({ agentId });
      const { result } = renderHook(() => useChatStore());

      // Seed the entry as the SWR onData handler would, with filter fields.
      act(() => {
        useChatStore.setState({
          topicDataMap: {
            [key]: {
              currentPage: 0,
              excludeStatuses: ['completed'],
              excludeTriggers: ['cron', 'eval'],
              hasMore: false,
              isExpandingPageSize: false,
              items: [{ id: 'topic-1', title: 'old' } as ChatTopic],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });

      // Simulate the post-sendMessage write-back which previously dropped filters.
      act(() => {
        result.current.internal_updateTopics(agentId, {
          items: [{ id: 'topic-2', title: 'new' } as ChatTopic],
          pageSize: 20,
          total: 2,
        });
      });

      const next = useChatStore.getState().topicDataMap[key];
      expect(next.excludeStatuses).toEqual(['completed']);
      expect(next.excludeTriggers).toEqual(['cron', 'eval']);
      expect(next.items.map((i) => i.id)).toEqual(['topic-2']);
    });
  });
});
