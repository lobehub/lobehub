import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '@lobechat/business-const';
import type { UIChatMessage } from '@lobechat/types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { topicService } from '@/services/topic';
import { useAiInfraStore } from '@/store/aiInfra';
import { aiModelSelectors } from '@/store/aiInfra/slices/aiModel/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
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
  describe('openNewTopicOrSaveTopic', () => {
    it('should call switchTopic if activeTopicId exists', async () => {
      const { result } = renderHook(() => useChatStore());
      await act(async () => {
        useChatStore.setState({ activeTopicId: 'existing-topic-id' });
      });

      const switchTopicSpy = vi.spyOn(result.current, 'switchTopic');

      await act(async () => {
        result.current.openNewTopicOrSaveTopic();
      });

      expect(switchTopicSpy).toHaveBeenCalled();
    });

    it('should call saveToTopic if activeTopicId does not exist', async () => {
      const { result } = renderHook(() => useChatStore());
      await act(async () => {
        useChatStore.setState({ activeTopicId: '' });
      });

      const saveToTopicSpy = vi.spyOn(result.current, 'saveToTopic');

      await act(async () => {
        await result.current.openNewTopicOrSaveTopic();
      });

      expect(saveToTopicSpy).toHaveBeenCalled();
    });

    it('should skip saveToTopic when a send is still in flight in the new-topic context', async () => {
      const { result } = renderHook(() => useChatStore());
      act(() => {
        useChatStore.setState({ activeAgentId: 'session', activeTopicId: undefined });
        // Simulate an in-flight send from the new-topic view (topic not created yet)
        result.current.startOperation({
          type: 'sendMessage',
          context: { agentId: 'session', topicId: null },
        });
      });

      const saveToTopicSpy = vi.spyOn(result.current, 'saveToTopic');

      await act(async () => {
        await result.current.openNewTopicOrSaveTopic();
      });

      expect(saveToTopicSpy).not.toHaveBeenCalled();
    });
  });
  describe('saveToTopic', () => {
    it('should not create a topic if there are no messages', async () => {
      const { result } = renderHook(() => useChatStore());
      act(() => {
        useChatStore.setState({
          messagesMap: {
            [messageMapKey({ agentId: 'session' })]: [],
          },
          activeAgentId: 'session',
        });
      });

      const createTopicSpy = vi.spyOn(topicService, 'createTopic');

      const topicId = await result.current.saveToTopic();

      expect(createTopicSpy).not.toHaveBeenCalled();
      expect(topicId).toBeUndefined();
    });

    it('should create a topic and bind messages to it', async () => {
      const { result } = renderHook(() => useChatStore());
      const messages = [{ id: 'message1' }, { id: 'message2' }] as UIChatMessage[];
      act(() => {
        useChatStore.setState({
          messagesMap: {
            [messageMapKey({ agentId: 'session-id' })]: messages,
          },
          activeAgentId: 'session-id',
        });
      });

      const createTopicSpy = vi
        .spyOn(topicService, 'createTopic')
        .mockResolvedValue('new-topic-id');

      const topicId = await result.current.saveToTopic();

      expect(createTopicSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'session-id',
          messages: messages.map((m) => m.id),
        }),
      );
      expect(topicId).toEqual('new-topic-id');
    });

    it('should fire the title summary without blocking saveToTopic', async () => {
      const { result } = renderHook(() => useChatStore());
      const messages = [{ id: 'message1' }, { id: 'message2' }] as UIChatMessage[];
      let resolveSummary!: () => void;
      const summaryPromise = new Promise<void>((resolve) => {
        resolveSummary = resolve;
      });

      act(() => {
        useChatStore.setState({
          activeAgentId: 'session-id',
          messagesMap: {
            [messageMapKey({ agentId: 'session-id' })]: messages,
          },
        });
      });

      vi.spyOn(result.current, 'internal_createTopic').mockResolvedValue('new-topic-id');
      const summarySpy = vi
        .spyOn(result.current, 'summaryTopicTitle')
        .mockReturnValue(summaryPromise);

      await act(async () => {
        // Resolves before the summary settles — the summary is fire-and-forget.
        await result.current.saveToTopic();
      });

      expect(summarySpy).toHaveBeenCalledWith('new-topic-id', messages);

      await act(async () => {
        resolveSummary();
        await summaryPromise;
      });
    });

    it('binds a deferred new topic to the staged project directory', async () => {
      // ROOT CAUSE: "+" on a project group defers the row to the first message.
      // Creating it with only the working-directory path left the topic outside
      // its project — missing from the project list, mis-grouped in the sidebar
      // and skipping the project-directory execution routing. The staged
      // directory must ride along on the create call.
      const { result } = renderHook(() => useChatStore());
      const messages = [{ id: 'message1' }] as UIChatMessage[];
      act(() => {
        useChatStore.setState({
          activeAgentId: 'session-id',
          messagesMap: {
            [messageMapKey({ agentId: 'session-id' })]: messages,
          },
          pendingNewTopicDirectory: {
            agentId: 'session-id',
            projectWorkingDirectoryId: 'binding-1',
          },
        });
      });

      const createTopicSpy = vi
        .spyOn(topicService, 'createTopic')
        .mockResolvedValue('new-topic-id');

      await result.current.saveToTopic();

      expect(createTopicSpy).toHaveBeenCalledWith(
        expect.objectContaining({ projectWorkingDirectoryId: 'binding-1' }),
      );
      // Consumed, so it cannot leak onto a later, unrelated topic.
      expect(useChatStore.getState().pendingNewTopicDirectory).toBeUndefined();
    });

    it('does not apply a staged directory that belongs to another agent', async () => {
      const { result } = renderHook(() => useChatStore());
      const messages = [{ id: 'message1' }] as UIChatMessage[];
      act(() => {
        useChatStore.setState({
          activeAgentId: 'session-id',
          messagesMap: {
            [messageMapKey({ agentId: 'session-id' })]: messages,
          },
          pendingNewTopicDirectory: {
            agentId: 'another-agent',
            projectWorkingDirectoryId: 'binding-1',
          },
        });
      });

      const createTopicSpy = vi
        .spyOn(topicService, 'createTopic')
        .mockResolvedValue('new-topic-id');

      await result.current.saveToTopic();

      expect(createTopicSpy).toHaveBeenCalledWith(
        expect.not.objectContaining({ projectWorkingDirectoryId: expect.anything() }),
      );
    });
  });

  describe('createTopic', () => {
    it.each(['createTopic', 'saveToTopic'] as const)(
      '%s waits for saved reasoning before persisting',
      async (method) => {
        const agentId = 'test-session-id';
        useChatStore.setState({
          activeAgentId: agentId,
          messagesMap: { [messageMapKey({ agentId })]: [{ id: 'message-1' } as UIChatMessage] },
          summaryTopicTitle: vi.fn().mockResolvedValue(undefined),
        });
        let loaded = false;
        let finishLoad!: () => void;
        vi.spyOn(aiModelSelectors, 'isModelHasReasoningControls').mockReturnValue(() => true);
        vi.spyOn(aiModelSelectors, 'isModelReasoningConfigLoaded').mockReturnValue(() => loaded);
        vi.spyOn(aiModelSelectors, 'modelReasoningPin').mockReturnValue(() => ({
          reasoningEffort: 'high',
        }));
        const ensure = vi
          .spyOn(useAiInfraStore.getState(), 'ensureModelReasoningConfig')
          .mockImplementation(
            () =>
              new Promise<void>((resolve) => {
                finishLoad = () => {
                  loaded = true;
                  resolve();
                };
              }),
          );
        const persist = vi.spyOn(topicService, 'createTopic').mockResolvedValue('loaded-topic');
        let pending!: Promise<string | undefined>;
        act(() => {
          pending = useChatStore.getState()[method]();
        });
        await waitFor(() => expect(ensure).toHaveBeenCalled());
        expect(persist).not.toHaveBeenCalled();
        await act(async () => {
          finishLoad();
          await pending;
        });
        expect(persist).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: { reasoningConfig: { reasoningEffort: 'high' } },
          }),
        );
      },
    );

    it('should create a new topic and update the store', async () => {
      const { result } = renderHook(() => useChatStore());
      const activeAgentId = 'test-session-id';
      const newTopicId = 'new-topic-id';
      const messages = [{ id: 'message-1' }, { id: 'message-2' }] as UIChatMessage[];

      await act(async () => {
        useChatStore.setState({
          activeAgentId,
          messagesMap: {
            [messageMapKey({ agentId: activeAgentId })]: messages,
          },
        });
      });

      const createTopicSpy = vi.spyOn(topicService, 'createTopic').mockResolvedValue(newTopicId);
      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');

      await act(async () => {
        const topicId = await result.current.createTopic();
        expect(topicId).toBe(newTopicId);
      });

      expect(createTopicSpy).toHaveBeenCalledWith({
        // The test never seeds agentMap, so snapshotAgentModel falls back to the
        // defaults — assert the constants so default-model bumps can't break this.
        model: DEFAULT_MODEL,
        provider: DEFAULT_PROVIDER,
        sessionId: activeAgentId,
        messages: messages.map((m) => m.id),
        title: 'defaultTitle',
      });
      expect(refreshTopicSpy).toHaveBeenCalled();
    });
  });
  describe('duplicateTopic', () => {
    it('should duplicate a topic and switch to the new topic', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'topic-1';
      const newTopicId = 'new-topic-id';
      const topics = [{ id: topicId, title: 'Original Topic' }] as ChatTopic[];

      await act(async () => {
        useChatStore.setState({
          activeAgentId: 'abc',
          topicDataMap: {
            [topicMapKey({ agentId: 'abc' })]: topicPage(topics, topics.length),
          },
        });
      });

      const cloneTopicSpy = vi.spyOn(topicService, 'cloneTopic').mockResolvedValue(newTopicId);
      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');
      const switchTopicSpy = vi.spyOn(result.current, 'switchTopic');

      await act(async () => {
        await result.current.duplicateTopic(topicId);
      });

      expect(cloneTopicSpy).toHaveBeenCalledWith(topicId, 'duplicateTitle_Original Topic');
      expect(refreshTopicSpy).toHaveBeenCalled();
      expect(switchTopicSpy).toHaveBeenCalledWith(newTopicId);
    });
  });
  describe('forkTopic', () => {
    it('should fork the active topic up to a message and switch to the new topic', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'topic-1';
      const newTopicId = 'forked-topic-id';
      const topics = [{ id: topicId, title: 'Original Topic' }] as ChatTopic[];

      await act(async () => {
        useChatStore.setState({
          activeAgentId: 'abc',
          activeTopicId: topicId,
          topicDataMap: {
            [topicMapKey({ agentId: 'abc' })]: topicPage(topics, topics.length),
          },
        });
      });

      const forkTopicSpy = vi.spyOn(topicService, 'forkTopic').mockResolvedValue(newTopicId);
      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');
      const switchTopicSpy = vi.spyOn(result.current, 'switchTopic');

      await act(async () => {
        await result.current.forkTopic('msg-2');
      });

      expect(forkTopicSpy).toHaveBeenCalledWith({
        id: topicId,
        messageId: 'msg-2',
        newTitle: 'forkTitle_Original Topic',
      });
      expect(refreshTopicSpy).toHaveBeenCalled();
      expect(switchTopicSpy).toHaveBeenCalledWith(newTopicId);
    });

    it('should not fork when there is no active topic', async () => {
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        useChatStore.setState({ activeTopicId: undefined });
      });

      const forkTopicSpy = vi.spyOn(topicService, 'forkTopic');

      await act(async () => {
        await result.current.forkTopic('msg-2');
      });

      expect(forkTopicSpy).not.toHaveBeenCalled();
    });
  });
});
