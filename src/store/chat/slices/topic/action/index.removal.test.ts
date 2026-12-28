import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import type { ChatTopic } from '@/types/topic';

import { useChatStore } from '../../../store';
import { setupTopicActions, topicPage } from './testSetup';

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
  describe('removeSessionTopics', () => {
    it('should remove all topics from the current session and refresh the topic list', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-session-id';
      await act(async () => {
        useChatStore.setState({ activeAgentId });
      });
      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');
      const switchTopicSpy = vi.spyOn(result.current, 'switchTopic');

      await act(async () => {
        await result.current.removeSessionTopics();
      });

      expect(topicService.removeTopicsByAgentId).toHaveBeenCalledWith(activeAgentId, 'own');
      expect(refreshTopicSpy).toHaveBeenCalled();
      expect(switchTopicSpy).toHaveBeenCalled();
    });

    it('forwards explicit workspace scope for an owner full delete', async () => {
      const { result } = renderHook(() => useChatStore());
      await act(async () => {
        useChatStore.setState({ activeAgentId: 'agent-owner' });
        await result.current.removeSessionTopics('workspace');
      });

      expect(topicService.removeTopicsByAgentId).toHaveBeenCalledWith('agent-owner', 'workspace');
    });
  });
  describe('removeGroupTopics', () => {
    it('should remove all topics through the group-scoped endpoint and refresh state', async () => {
      const { result } = renderHook(() => useChatStore());
      const groupId = 'group-delete';
      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic').mockResolvedValue(undefined);
      const switchTopicSpy = vi.spyOn(result.current, 'switchTopic').mockResolvedValue(undefined);

      await act(async () => {
        await result.current.removeGroupTopics(groupId);
      });

      expect(topicService.removeTopicsByGroupId).toHaveBeenCalledWith(groupId, 'own');
      expect(refreshTopicSpy).toHaveBeenCalled();
      expect(switchTopicSpy).toHaveBeenCalled();
    });

    it('forwards explicit workspace scope through the group endpoint', async () => {
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        await result.current.removeGroupTopics('group-owner', 'workspace');
      });

      expect(topicService.removeTopicsByGroupId).toHaveBeenCalledWith('group-owner', 'workspace');
    });
  });
  describe('removeAllTopics', () => {
    it('should remove all topics and refresh the topic list', async () => {
      const { result } = renderHook(() => useChatStore());

      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');

      await act(async () => {
        await result.current.removeAllTopics();
      });

      expect(topicService.removeAllTopic).toHaveBeenCalled();
      expect(refreshTopicSpy).toHaveBeenCalled();
    });
  });
  describe('removeTopic', () => {
    it('should remove a specific topic and its messages, then refresh the topic list', async () => {
      const topicId = 'topic-1';
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-session-id';

      await act(async () => {
        useChatStore.setState({ activeAgentId, activeTopicId: topicId });
      });

      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');
      const switchTopicSpy = vi.spyOn(result.current, 'switchTopic');

      await act(async () => {
        await result.current.removeTopic(topicId);
      });

      expect(topicService.removeTopic).toHaveBeenCalledWith(topicId, undefined);
      expect(refreshTopicSpy).toHaveBeenCalled();
      expect(switchTopicSpy).toHaveBeenCalled();
    });

    it('should evict a detail-only topic after deletion', async () => {
      const topicId = 'archived-topic';
      const { result } = renderHook(() => useChatStore());

      act(() => {
        useChatStore.setState({
          activeAgentId: 'test-session-id',
          topicDataMap: {},
          topicDetailMap: {
            [topicId]: { id: topicId, status: 'completed', title: 'Archived' } as ChatTopic,
          },
        });
      });
      vi.spyOn(result.current, 'refreshTopic').mockResolvedValue(undefined);

      await act(async () => {
        await result.current.removeTopic(topicId);
      });

      expect(useChatStore.getState().topicDetailMap[topicId]).toBeUndefined();
    });
    it('should forward removeFiles so the topic attachments are deleted', async () => {
      const topicId = 'topic-1';
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-session-id';

      await act(async () => {
        useChatStore.setState({ activeAgentId, activeTopicId: topicId });
      });

      vi.spyOn(result.current, 'refreshTopic').mockResolvedValue(undefined);

      await act(async () => {
        await result.current.removeTopic(topicId, true);
      });

      expect(topicService.removeTopic).toHaveBeenCalledWith(topicId, true);
    });

    it('should remove a specific topic and its messages, then not switch topic if not active', async () => {
      const topicId = 'topic-1';
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-session-id';

      await act(async () => {
        useChatStore.setState({ activeAgentId });
      });

      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');
      const switchTopicSpy = vi.spyOn(result.current, 'switchTopic');

      await act(async () => {
        await result.current.removeTopic(topicId);
      });

      expect(topicService.removeTopic).toHaveBeenCalledWith(topicId, undefined);
      expect(refreshTopicSpy).toHaveBeenCalled();
      expect(switchTopicSpy).not.toHaveBeenCalled();
    });

    it('should remove topic when activeGroupId is set (group scenario)', async () => {
      const topicId = 'topic-1';
      const { result } = renderHook(() => useChatStore());
      const activeGroupId = 'test-group-id';

      await act(async () => {
        useChatStore.setState({ activeGroupId, activeTopicId: topicId });
      });

      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');
      const switchTopicSpy = vi.spyOn(result.current, 'switchTopic');

      await act(async () => {
        await result.current.removeTopic(topicId);
      });

      expect(topicService.removeTopic).toHaveBeenCalledWith(topicId, undefined);
      expect(refreshTopicSpy).toHaveBeenCalled();
      expect(switchTopicSpy).toHaveBeenCalled();
    });

    it('removes the topic from a project page, where no agent or group is open', async () => {
      const topicId = 'topic-1';
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        useChatStore.setState({ activeAgentId: undefined, activeGroupId: undefined });
      });

      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');

      await act(async () => {
        await result.current.removeTopic(topicId);
      });

      expect(topicService.removeTopic).toHaveBeenCalledWith(topicId, undefined);
      expect(refreshTopicSpy).not.toHaveBeenCalled();
    });

    it('should keep expanded pagination state after removing a topic', async () => {
      const topicId = 'topic-21';
      const activeAgentId = 'expanded-agent';
      const existingTopics = Array.from({ length: 40 }, (_, index) => ({
        id: `topic-${index + 1}`,
        title: `Topic ${index + 1}`,
      })) as ChatTopic[];
      const { result } = renderHook(() => useChatStore());

      act(() => {
        useChatStore.setState({
          activeAgentId,
          topicDataMap: {
            [topicMapKey({ agentId: activeAgentId })]: {
              currentPage: 1,
              hasMore: true,
              isInbox: false,
              items: existingTopics,
              pageSize: 20,
              total: 60,
            },
          },
        });
      });

      vi.spyOn(result.current, 'refreshTopic').mockResolvedValue(undefined);

      await act(async () => {
        await result.current.removeTopic(topicId);
      });

      const topicData =
        useChatStore.getState().topicDataMap[topicMapKey({ agentId: activeAgentId })];

      expect(topicService.removeTopic).toHaveBeenCalledWith(topicId, undefined);
      expect(topicData).toMatchObject({
        currentPage: 1,
        hasMore: true,
        total: 59,
      });
      expect(topicData.items).toHaveLength(39);
      expect(topicData.items.some((topic) => topic.id === topicId)).toBe(false);
    });

    it('should initialize addTopic total correctly for empty containers', async () => {
      const activeAgentId = 'empty-agent';
      const { result } = renderHook(() => useChatStore());

      act(() => {
        useChatStore.setState({ activeAgentId, topicDataMap: {} });
      });

      act(() => {
        result.current.internal_dispatchTopic(
          {
            type: 'addTopic',
            value: { id: 'topic-1', messages: [], sessionId: activeAgentId, title: 'Topic 1' },
          },
          'test/addTopic',
        );
      });

      const topicData =
        useChatStore.getState().topicDataMap[topicMapKey({ agentId: activeAgentId })];

      expect(topicData.items).toHaveLength(1);
      expect(topicData.total).toBe(1);
      expect(topicData.hasMore).toBe(false);
    });
  });

  describe('removeUnstarredTopic', () => {
    it('should remove unstarred topics and refresh the topic list', async () => {
      const { result } = renderHook(() => useChatStore());
      const topics = [
        { id: 'topic-1', favorite: false },
        { id: 'topic-2', favorite: true },
        { id: 'topic-3', favorite: false },
      ] as ChatTopic[];
      // Set up mock state with unstarred topics
      await act(async () => {
        useChatStore.setState({
          activeAgentId: 'abc',
          topicDataMap: {
            [topicMapKey({ agentId: 'abc' })]: topicPage(topics, topics.length),
          },
        });
      });
      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');
      const switchTopicSpy = vi.spyOn(result.current, 'switchTopic');

      await act(async () => {
        await result.current.removeUnstarredTopic();
      });

      expect(topicService.batchRemoveTopics).toHaveBeenCalledWith(['topic-1', 'topic-3']);
      expect(refreshTopicSpy).toHaveBeenCalled();
      expect(switchTopicSpy).toHaveBeenCalled();
    });

    it('removes only the signed-in user’s unstarred topics when onlyOwn is enabled', async () => {
      const { result } = renderHook(() => useChatStore());
      const topics = [
        { id: 'own-unstarred', favorite: false, userId: 'user-1' },
        { id: 'other-unstarred', favorite: false, userId: 'user-2' },
        { id: 'own-starred', favorite: true, userId: 'user-1' },
      ] as ChatTopic[];
      await act(async () => {
        useChatStore.setState({
          activeAgentId: 'abc',
          topicDataMap: {
            [topicMapKey({ agentId: 'abc' })]: {
              currentPage: 0,
              hasMore: false,
              items: topics,
              pageSize: 20,
              total: topics.length,
            },
          },
        });
      });

      await act(async () => {
        await result.current.removeUnstarredTopic({ onlyOwn: true });
      });

      expect(topicService.batchRemoveTopics).toHaveBeenCalledWith(['own-unstarred']);
    });
  });
});
