import { act, renderHook, waitFor } from '@testing-library/react';
import type { Mock } from 'vitest';
import { describe, expect, it, vi } from 'vitest';

import { mutate } from '@/libs/swr';
import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import { getHomeStoreState } from '@/store/home';
import type { ChatTopic } from '@/types/topic';

import { useChatStore } from '../../../store';
import { setupTopicActions } from './testSetup';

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
  describe('favoriteTopic', () => {
    it('should update the favorite state of a topic and refresh topics', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'topic-id';
      const favState = true;

      const updateFavoriteSpy = vi
        .spyOn(topicService, 'updateTopic')
        .mockResolvedValue(undefined as any);

      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');

      await act(async () => {
        await result.current.favoriteTopic(topicId, favState);
      });

      expect(updateFavoriteSpy).toHaveBeenCalledWith(topicId, { favorite: favState });
      expect(refreshTopicSpy).toHaveBeenCalled();
    });

    // Regression tests for issue #12072
    it('should handle non-array groups in SWR cache without throwing TypeError', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'topic-id';
      const favState = true;
      const activeAgentId = 'test-agent';

      await act(async () => {
        useChatStore.setState({ activeAgentId });
      });

      const updateFavoriteSpy = vi
        .spyOn(topicService, 'updateTopic')
        .mockResolvedValue(undefined as any);

      // Mock mutate to receive a non-array value (malformed cache)
      (mutate as Mock).mockImplementation(async (_key, updateFn) => {
        if (typeof updateFn === 'function') {
          // Pass non-array values to test defensive checks
          const testCases = [
            null,
            undefined,
            'string-instead-of-array',
            { wrongStructure: true },
            42,
          ];

          for (const malformedData of testCases) {
            const result = updateFn(malformedData);
            // Should return the malformed data as-is without throwing
            expect(result).toBe(malformedData);
          }
        }
      });

      // Should not throw TypeError when cache has malformed data
      await act(async () => {
        await expect(result.current.favoriteTopic(topicId, favState)).resolves.not.toThrow();
      });

      expect(updateFavoriteSpy).toHaveBeenCalledWith(topicId, { favorite: favState });
    });

    it('should handle groups with non-array topics field without throwing TypeError', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'topic-id';
      const favState = true;
      const activeAgentId = 'test-agent';

      await act(async () => {
        useChatStore.setState({ activeAgentId });
      });

      const updateFavoriteSpy = vi
        .spyOn(topicService, 'updateTopic')
        .mockResolvedValue(undefined as any);

      // Mock mutate to test groups with malformed topics field
      (mutate as Mock).mockImplementation(async (_key, updateFn) => {
        if (typeof updateFn === 'function') {
          // Test groups where topics is not an array
          const malformedGroups = [
            {
              cronJob: {},
              cronJobId: 'job-1',
              topics: null, // topics is null
            },
            {
              cronJob: {},
              cronJobId: 'job-2',
              topics: undefined, // topics is undefined
            },
            {
              cronJob: {},
              cronJobId: 'job-3',
              topics: 'not-an-array', // topics is a string
            },
            {
              cronJob: {},
              cronJobId: 'job-4',
              topics: { id: 'malformed' }, // topics is an object
            },
          ];

          const result = updateFn(malformedGroups);

          // When no topic matches, the function returns original groups unchanged
          // The important thing is it doesn't throw a TypeError on .map()
          expect(result).toBe(malformedGroups);
        }
      });

      // Should not throw TypeError when groups have malformed topics
      await act(async () => {
        await expect(result.current.favoriteTopic(topicId, favState)).resolves.not.toThrow();
      });

      expect(updateFavoriteSpy).toHaveBeenCalledWith(topicId, { favorite: favState });
    });

    it('should correctly update favorite state in well-formed cache data', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'topic-to-favorite';
      const favState = true;
      const activeAgentId = 'test-agent';

      await act(async () => {
        useChatStore.setState({ activeAgentId });
      });

      const updateFavoriteSpy = vi
        .spyOn(topicService, 'updateTopic')
        .mockResolvedValue(undefined as any);

      // Mock mutate to test correct behavior with well-formed data
      (mutate as Mock).mockImplementation(async (_key, updateFn) => {
        if (typeof updateFn === 'function') {
          const wellFormedGroups = [
            {
              cronJob: {},
              cronJobId: 'job-1',
              topics: [
                { id: 'other-topic', favorite: false, title: 'Other' },
                { id: topicId, favorite: false, title: 'Target' },
              ],
            },
          ];

          const result = updateFn(wellFormedGroups);

          // Should return updated array with favorite state changed
          expect(Array.isArray(result)).toBe(true);
          const updatedTopic = result[0].topics.find((t: any) => t.id === topicId);
          expect(updatedTopic).toBeDefined();
          expect(updatedTopic.favorite).toBe(favState);

          // Other topics should remain unchanged
          const otherTopic = result[0].topics.find((t: any) => t.id === 'other-topic');
          expect(otherTopic.favorite).toBe(false);
        }
      });

      await act(async () => {
        await result.current.favoriteTopic(topicId, favState);
      });

      expect(updateFavoriteSpy).toHaveBeenCalledWith(topicId, { favorite: favState });
    });

    it('should return original groups when no updates are needed', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'topic-already-favorited';
      const favState = true;
      const activeAgentId = 'test-agent';

      await act(async () => {
        useChatStore.setState({ activeAgentId });
      });

      const updateFavoriteSpy = vi
        .spyOn(topicService, 'updateTopic')
        .mockResolvedValue(undefined as any);

      // Mock mutate to test no-op scenario
      (mutate as Mock).mockImplementation(async (_key, updateFn) => {
        if (typeof updateFn === 'function') {
          const originalGroups = [
            {
              cronJob: {},
              cronJobId: 'job-1',
              topics: [
                { id: topicId, favorite: true, title: 'Already Favorited' }, // Already has the target state
              ],
            },
          ];

          const result = updateFn(originalGroups);

          // Should return the same reference when no updates are made
          expect(result).toBe(originalGroups);
        }
      });

      await act(async () => {
        await result.current.favoriteTopic(topicId, favState);
      });

      expect(updateFavoriteSpy).toHaveBeenCalledWith(topicId, { favorite: favState });
    });
  });
  describe('updateTopicStatus', () => {
    // Unique ids: updateTopicStatus registers a TTL-bounded pending status-write
    // in a private map that beforeEach's state reset can't clear, so a shared id
    // would bleed status onto other tests' fetched-topic fixtures.
    it('stamps completedAt when archiving (status: completed)', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'update-status-completed-topic';

      const updateSpy = vi.spyOn(topicService, 'updateTopic').mockResolvedValue(undefined as any);

      await act(async () => {
        await result.current.updateTopicStatus({ status: 'completed', topicId });
      });

      // "Archive" persists the completion timestamp alongside the status so the
      // bulk/stale archive matches the single-item markTopicCompleted.
      expect(updateSpy).toHaveBeenCalledWith(topicId, {
        completedAt: expect.any(Date),
        status: 'completed',
      });
    });

    it('does not touch completedAt for non-completed transitions', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'update-status-running-topic';

      const updateSpy = vi.spyOn(topicService, 'updateTopic').mockResolvedValue(undefined as any);

      await act(async () => {
        await result.current.updateTopicStatus({ status: 'running', topicId });
      });

      // Agent-run status writes must stay a pure status update — no completedAt.
      expect(updateSpy).toHaveBeenCalledWith(topicId, { status: 'running' });
    });
  });

  describe('updateTopicTitle', () => {
    it('should call topicService.updateTitle with correct parameters and refresh the topic', async () => {
      const topicId = 'topic-id';
      const newTitle = 'Updated Topic Title';
      // Mock the topicService.updateTitle to resolve immediately

      const spyOn = vi.spyOn(topicService, 'updateTopic');

      const { result } = renderHook(() => useChatStore());

      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');

      // Call the action with the topicId and newTitle
      await act(async () => {
        await result.current.updateTopicTitle(topicId, newTitle);
      });

      // Verify that the topicService.updateTitle was called with correct parameters
      expect(spyOn).toHaveBeenCalledWith(topicId, {
        title: 'Updated Topic Title',
      });

      // Verify that the refreshTopic was called to update the state
      expect(refreshTopicSpy).toHaveBeenCalled();
    });

    it('should update the detail cache when the topic is absent from list buckets', async () => {
      const topicId = 'archived-topic';
      const { result } = renderHook(() => useChatStore());

      act(() => {
        useChatStore.setState({
          topicDataMap: {},
          topicDetailMap: {
            [topicId]: { id: topicId, status: 'completed', title: 'Old title' } as ChatTopic,
          },
        });
      });
      vi.spyOn(result.current, 'refreshTopic').mockResolvedValue(undefined);

      await act(async () => {
        await result.current.updateTopicTitle(topicId, 'New title');
      });

      expect(useChatStore.getState().topicDetailMap[topicId]).toMatchObject({
        status: 'completed',
        title: 'New title',
      });
    });
  });

  describe('optimistic topic updates', () => {
    const seed = (agentId: string) => {
      const containerKey = topicMapKey({ agentId });
      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          topicDataMap: {
            [containerKey]: {
              currentPage: 0,
              hasMore: false,
              items: [{ favorite: false, id: 'topic-1', title: 'Old' }] as ChatTopic[],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });
      return containerKey;
    };

    it('shows a rename immediately and keeps it after the server confirms', async () => {
      const containerKey = seed('agent-rename');
      let resolveUpdate!: () => void;
      vi.mocked(topicService.updateTopic).mockImplementation(
        () => new Promise((resolve) => (resolveUpdate = () => resolve(undefined as any))),
      );

      let pending!: Promise<void>;
      act(() => {
        pending = useChatStore.getState().updateTopicTitle('topic-1', 'New');
      });
      expect(useChatStore.getState().topicDataMap[containerKey].items[0].title).toBe('New');

      await act(async () => {
        resolveUpdate();
        await pending;
      });
      expect(useChatStore.getState().topicDataMap[containerKey].items[0].title).toBe('New');
      expect(useChatStore.getState().topicListReplica.entries[containerKey].pending).toEqual([]);
    });

    it('rolls a failed favorite back instead of leaving the optimistic value', async () => {
      const containerKey = seed('agent-favorite-fail');
      vi.mocked(topicService.updateTopic).mockRejectedValue(new Error('offline'));

      await act(async () => {
        await expect(useChatStore.getState().favoriteTopic('topic-1', true)).rejects.toThrow(
          'offline',
        );
      });

      expect(useChatStore.getState().topicDataMap[containerKey].items[0].favorite).toBe(false);
    });

    it('keeps an in-flight rename when a background revalidation lands', async () => {
      const agentId = 'agent-rename-revalidate';
      const containerKey = seed(agentId);
      let resolveUpdate!: () => void;
      vi.mocked(topicService.updateTopic).mockImplementation(
        () => new Promise((resolve) => (resolveUpdate = () => resolve(undefined as any))),
      );
      (topicService.getTopics as Mock).mockResolvedValue({
        items: [{ favorite: false, id: 'topic-1', title: 'Old' }],
        total: 1,
      });

      let pending!: Promise<void>;
      act(() => {
        pending = useChatStore.getState().updateTopicTitle('topic-1', 'New');
      });

      renderHook(() => useChatStore().useFetchTopics(true, { agentId, pageSize: 20 }));
      await waitFor(() => expect(topicService.getTopics).toHaveBeenCalled());
      await waitFor(() =>
        expect(useChatStore.getState().topicListReplica.entries[containerKey].source).toBe(
          'server',
        ),
      );
      // The stale server row is rebased under the pending rename.
      expect(useChatStore.getState().topicDataMap[containerKey].items[0].title).toBe('New');

      await act(async () => {
        resolveUpdate();
        await pending;
      });
    });
  });

  describe('internal_updateTopic', () => {
    it('should propagate the error when updating a topic fails', async () => {
      const { result } = renderHook(() => useChatStore());
      const agentId = 'agent-1';
      const topicId = 'topic-1';
      const key = topicMapKey({ agentId });
      const topic: ChatTopic = {
        createdAt: Date.now(),
        favorite: false,
        id: topicId,
        sessionId: agentId,
        title: 'Topic',
        updatedAt: Date.now(),
      };

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          topicDataMap: {
            [key]: {
              currentPage: 0,
              hasMore: false,
              isExpandingPageSize: false,
              isLoadingMore: false,
              items: [topic],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });

      vi.spyOn(topicService, 'updateTopic').mockRejectedValue(new Error('rename failed'));

      await act(async () => {
        await expect(
          result.current.internal_updateTopic(topicId, { title: 'New' }),
        ).rejects.toThrow('rename failed');
      });
    });

    it('carries a new title, and only a title, into Recent', async () => {
      const sync = vi.spyOn(getHomeStoreState(), 'syncRecentTopicTitle').mockResolvedValue();
      const { result } = renderHook(() => useChatStore());
      vi.spyOn(result.current, 'refreshTopic').mockResolvedValue(undefined);
      vi.spyOn(topicService, 'updateTopic').mockResolvedValue(undefined as never);

      await act(() => result.current.internal_updateTopic('topic-1', { favorite: true }));
      expect(sync).not.toHaveBeenCalled();

      await act(() => result.current.internal_updateTopic('topic-1', { title: 'Trip plan' }));
      expect(sync).toHaveBeenCalledExactlyOnceWith('topic-1', 'Trip plan');
      sync.mockRestore();
    });

    it('passes a saved message on to Recent', () => {
      const touch = vi.spyOn(getHomeStoreState(), 'touchRecentTopic').mockResolvedValue();
      useChatStore.getState().internal_touchRecentTopic('topic-1');

      expect(touch).toHaveBeenCalledExactlyOnceWith('topic-1');
      touch.mockRestore();
    });

    it('propagates a topic change to the sidebar, management page and detail resources', async () => {
      const { result } = renderHook(() => useChatStore());
      const agentId = 'agent-entity';
      const key = topicMapKey({ agentId });
      const topic = { favorite: false, id: 'topic-entity', title: 'Topic' } as ChatTopic;
      const bucket = { currentPage: 0, hasMore: false, items: [topic], pageSize: 20, total: 1 };

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          agentTopicsViewMap: { [key]: { ...bucket, withDetails: true } },
          topicDataMap: { [key]: bucket },
          topicDetailMap: { [topic.id]: topic },
        });
      });
      vi.spyOn(result.current, 'refreshTopic').mockResolvedValue(undefined);
      const server = vi.spyOn(topicService, 'updateTopic');

      // A failed write rolls back in every resource.
      server.mockRejectedValueOnce(new Error('rename failed'));
      await act(async () => {
        await expect(
          result.current.internal_updateTopic(topic.id, { title: 'Renamed' }),
        ).rejects.toThrow('rename failed');
      });
      let state = useChatStore.getState();
      expect(state.topicDataMap[key].items[0].title).toBe('Topic');
      expect(state.agentTopicsViewMap[key].items[0].title).toBe('Topic');
      expect(state.topicDetailMap[topic.id].title).toBe('Topic');

      // A confirmed write lands in all three.
      server.mockResolvedValueOnce(undefined as any);
      await act(async () => {
        await result.current.internal_updateTopic(topic.id, { favorite: true });
      });
      state = useChatStore.getState();
      expect(state.topicDataMap[key].items[0].favorite).toBe(true);
      expect(state.agentTopicsViewMap[key].items[0].favorite).toBe(true);
      expect(state.topicDetailMap[topic.id].favorite).toBe(true);

      // A delete reaches all three, with list totals adjusted.
      act(() => {
        result.current.internal_dispatchTopic({ id: topic.id, type: 'deleteTopic' });
      });
      state = useChatStore.getState();
      expect(state.topicDataMap[key]).toMatchObject({ items: [], total: 0 });
      expect(state.agentTopicsViewMap[key]).toMatchObject({ items: [], total: 0 });
      expect(state.topicDetailMap[topic.id]).toBeUndefined();
    });
  });

  describe('replaceTopicId', () => {
    it('should swap the optimistic topic row to the server topic id', () => {
      const { result } = renderHook(() => useChatStore());
      const agentId = 'agent-1';
      const key = topicMapKey({ agentId });
      const optimisticTopic: ChatTopic = {
        createdAt: Date.now(),
        favorite: false,
        id: 'tmp_topic_1',
        sessionId: agentId,
        title: '666',
        updatedAt: Date.now(),
      };

      act(() => {
        useChatStore.setState({
          activeAgentId: agentId,
          topicDataMap: {
            [key]: {
              currentPage: 0,
              hasMore: false,
              isExpandingPageSize: false,
              isLoadingMore: false,
              items: [optimisticTopic],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });

      act(() => {
        result.current.internal_replaceTopicId({
          agentId,
          nextId: 'topic-1',
          previousId: 'tmp_topic_1',
          value: { sessionId: agentId },
        });
      });

      expect(result.current.topicDataMap[key].items).toEqual([
        expect.objectContaining({
          id: 'topic-1',
          sessionId: agentId,
          title: '666',
        }),
      ]);
    });
  });
});
