import { TOPIC_TITLE_JSON_SCHEMA } from '@lobechat/prompts';
import type { UIChatMessage } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { LOADING_FLAT } from '@/const/message';
import { aiChatService } from '@/services/aiChat';
import { chatService } from '@/services/chat';
import { messageService } from '@/services/message';
import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import type { ChatTopic } from '@/types/topic';

import { useChatStore } from '../../../store';
import { setupTopicActions, topicPage, topicState } from './testSetup';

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
  describe('summaryTopicTitle', () => {
    it('summarizes an uncached Project topic using its own Agent messages', async () => {
      const topicId = 'project-uncached-topic';
      const messages = [
        { id: 'project-message', content: 'Work in my project', role: 'user' },
      ] as UIChatMessage[];
      useChatStore.setState({
        activeAgentId: 'unrelated-agent',
        topicDataMap: {},
        topicDetailMap: {},
      });
      vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue({
        id: topicId,
        title: 'Old title',
        createdAt: 1,
        updatedAt: 1,
      });
      vi.spyOn(messageService, 'getMessages').mockResolvedValue(messages);
      vi.spyOn(aiChatService, 'generateJSON').mockResolvedValue({
        data: { title: 'Project summary' },
      } as never);
      const update = vi
        .spyOn(useChatStore.getState(), 'internal_updateTopic')
        .mockResolvedValue(undefined);
      await useChatStore.getState().autoRenameTopicTitle(topicId, 'project-agent');
      expect(messageService.getMessages).toHaveBeenCalledWith({
        agentId: 'project-agent',
        topicId,
      });
      expect(update).toHaveBeenCalledWith(topicId, { title: 'Project summary' });
      expect(useChatStore.getState().activeAgentId).toBe('unrelated-agent');
    });

    it('should wait for assistant text before summarizing an audio-only conversation', async () => {
      const topicId = 'topic-1';
      const messages = [
        {
          audioList: [{ alt: 'voice.webm', id: 'audio-1', url: 'https://example.com/voice.webm' }],
          content: '',
          id: 'message-1',
          role: 'user',
        },
        { content: LOADING_FLAT, id: 'message-2', role: 'assistant' },
      ] as UIChatMessage[];
      const topics = [{ id: topicId, title: '' }] as ChatTopic[];
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        useChatStore.setState(topicState(topicMapKey({ agentId: 'test' }), topics, topics.length));
      });

      const updateTitleSpy = vi.spyOn(result.current, 'internal_updateTopicTitleInSummary');
      const generateSpy = vi.spyOn(aiChatService, 'generateJSON');

      await act(async () => {
        await result.current.summaryTopicTitle(topicId, messages);
      });

      expect(updateTitleSpy).not.toHaveBeenCalled();
      expect(generateSpy).not.toHaveBeenCalled();
    });

    it('should preserve the existing summary behavior for a non-audio attachment-only conversation', async () => {
      const topicId = 'topic-1';
      const messages = [
        {
          content: '',
          id: 'message-1',
          imageList: [{ alt: 'photo.png', id: 'image-1', url: 'https://example.com/photo.png' }],
          role: 'user',
        },
        { content: LOADING_FLAT, id: 'message-2', role: 'assistant' },
      ] as UIChatMessage[];
      const topics = [{ id: topicId, title: '' }] as ChatTopic[];
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        useChatStore.setState(topicState(topicMapKey({ agentId: 'test' }), topics, topics.length));
      });

      const updateTitleSpy = vi.spyOn(result.current, 'internal_updateTopicTitleInSummary');
      const generateSpy = vi.spyOn(aiChatService, 'generateJSON').mockResolvedValue({
        data: { title: 'Shared Image' },
        tracingId: 'tracing-1',
      } as any);

      await act(async () => {
        await result.current.summaryTopicTitle(topicId, messages);
      });

      expect(updateTitleSpy).toHaveBeenCalledWith(topicId, LOADING_FLAT);
      expect(generateSpy).toHaveBeenCalledOnce();
      expect(generateSpy.mock.calls[0][0].metadata).toEqual({
        topicId,
        trigger: RequestTrigger.TopicTitle,
      });
    });

    it('should summarize the final answer inside an assistant group for an audio-only conversation', async () => {
      const topicId = 'topic-1';
      const finalAnswer = 'The recording asks how to list files in the current directory.';
      const messages = [
        {
          audioList: [{ alt: 'voice.webm', id: 'audio-1', url: 'https://example.com/voice.webm' }],
          content: '',
          id: 'message-1',
          role: 'user',
        },
        {
          children: [
            {
              content: 'Analyzing the recording.',
              id: 'message-2-tool',
              tools: [{ apiName: 'analyzeMedia', id: 'tool-1' }],
            },
            { content: finalAnswer, id: 'message-2-answer' },
          ],
          content: '',
          id: 'message-2',
          role: 'assistantGroup',
        },
      ] as UIChatMessage[];
      const topics = [{ id: topicId, title: '' }] as ChatTopic[];
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        useChatStore.setState(topicState(topicMapKey({ agentId: 'test' }), topics, topics.length));
      });

      const generateSpy = vi.spyOn(aiChatService, 'generateJSON').mockResolvedValue({
        data: { title: 'List Current Directory Files' },
        tracingId: 'tracing-1',
      } as any);

      await act(async () => {
        await result.current.summaryTopicTitle(topicId, messages);
      });

      const promptMessages = generateSpy.mock.calls[0][0].messages;
      expect(promptMessages.at(-1)?.content).toContain(finalAnswer);
    });

    it('should deduplicate concurrent title requests for the same topic', async () => {
      const topicId = 'topic-1';
      const messages = [{ content: 'Hello', id: 'message-1', role: 'user' }] as UIChatMessage[];
      const topics = [{ id: topicId, title: 'Default Topic' }] as ChatTopic[];
      const { result } = renderHook(() => useChatStore());

      await act(async () => {
        useChatStore.setState(topicState(topicMapKey({ agentId: 'test' }), topics, topics.length));
      });

      let resolveGeneration!: (value: unknown) => void;
      const generation = new Promise((resolve) => {
        resolveGeneration = resolve;
      });
      const generateSpy = vi
        .spyOn(aiChatService, 'generateJSON')
        .mockReturnValue(generation as any);

      let firstRequest!: Promise<void>;
      let secondRequest!: Promise<void>;
      act(() => {
        firstRequest = result.current.summaryTopicTitle(topicId, messages);
        secondRequest = result.current.summaryTopicTitle(topicId, messages);
      });

      expect(generateSpy).toHaveBeenCalledOnce();

      await act(async () => {
        resolveGeneration({ data: { title: '  ' }, tracingId: 'tracing-1' });
        await Promise.all([firstRequest, secondRequest]);
      });
    });

    it('should show a loading placeholder when auto-summarizing a topic without a title', async () => {
      const topicId = 'topic-1';
      const messages = [{ id: 'message-1', content: 'Hello' }] as UIChatMessage[];
      const topics = [{ id: 'topic-1', title: '' }] as ChatTopic[];
      const { result } = renderHook(() => useChatStore());
      await act(async () => {
        useChatStore.setState({
          topicDataMap: {
            [topicMapKey({ agentId: 'test' })]: topicPage(topics, topics.length),
          },
          activeAgentId: 'test',
        });
      });

      // Mock the `updateTopicTitleInSummary` and `refreshTopic` for spying
      const updateTopicTitleInSummarySpy = vi.spyOn(
        result.current,
        'internal_updateTopicTitleInSummary',
      );
      const refreshTopicSpy = vi.spyOn(result.current, 'refreshTopic');

      vi.spyOn(aiChatService, 'generateJSON').mockResolvedValue({
        data: { title: 'Summarized Title' },
        tracingId: 'tracing-1',
      } as any);

      await act(async () => {
        await result.current.summaryTopicTitle(topicId, messages);
      });

      // Verify that the title was updated and the topic was refreshed
      expect(updateTopicTitleInSummarySpy).toHaveBeenCalledWith(topicId, LOADING_FLAT);
      expect(refreshTopicSpy).toHaveBeenCalled();
    });

    it('should keep an optimistic title visible until the summarized title is ready', async () => {
      const topicId = 'topic-1';
      const messages = [{ id: 'message-1', content: 'Hello' }] as UIChatMessage[];
      const optimisticTitle = '阅读下面的材料，根据要求写作。';
      const topics = [{ id: topicId, title: optimisticTitle }] as ChatTopic[];
      const { result } = renderHook(() => useChatStore());
      await act(async () => {
        useChatStore.setState({
          topicDataMap: {
            [topicMapKey({ agentId: 'test' })]: topicPage(topics, topics.length),
          },
          activeAgentId: 'test',
        });
      });

      const updateTopicTitleInSummarySpy = vi.spyOn(
        result.current,
        'internal_updateTopicTitleInSummary',
      );
      const updateTopicSpy = vi.spyOn(result.current, 'internal_updateTopic');

      vi.spyOn(aiChatService, 'generateJSON').mockResolvedValue({
        data: { title: 'Summarized Title' },
        tracingId: 'tracing-1',
      } as any);

      await act(async () => {
        await result.current.summaryTopicTitle(topicId, messages);
      });

      expect(updateTopicTitleInSummarySpy).not.toHaveBeenCalledWith(topicId, LOADING_FLAT);
      expect(updateTopicSpy).toHaveBeenCalledWith(topicId, { title: 'Summarized Title' });
    });

    describe('structured generation', () => {
      const topicId = 'topic-1';
      const messages = [{ id: 'message-1', content: 'Hello' }] as UIChatMessage[];

      const seedTopic = async (title: string) => {
        const topics = [{ id: topicId, title }] as ChatTopic[];
        const { result } = renderHook(() => useChatStore());

        await act(async () => {
          useChatStore.setState({
            topicDataMap: {
              [topicMapKey({ agentId: 'test' })]: topicPage(topics, topics.length),
            },
            activeAgentId: 'test',
          });
        });

        return result;
      };

      it('generates against the topic-title schema instead of a chat completion', async () => {
        const result = await seedTopic('');
        const generateSpy = vi.spyOn(aiChatService, 'generateJSON').mockResolvedValue({
          data: { title: '简单问候' },
          tracingId: 'tracing-1',
        } as any);
        const completionSpy = vi.spyOn(chatService, 'fetchPresetTaskResult');

        await act(async () => {
          await result.current.summaryTopicTitle(topicId, messages);
        });

        expect(completionSpy).not.toHaveBeenCalled();
        expect(generateSpy.mock.calls[0][0]).toMatchObject({
          schema: TOPIC_TITLE_JSON_SCHEMA,
          tracing: { scenario: 'topic_title', topicId },
        });
      });

      it('reads the title off the parsed object', async () => {
        const result = await seedTopic('');
        const updateTopicSpy = vi.spyOn(result.current, 'internal_updateTopic');

        vi.spyOn(aiChatService, 'generateJSON').mockResolvedValue({
          data: { title: '简单问候' },
          tracingId: 'tracing-1',
        } as any);

        await act(async () => {
          await result.current.summaryTopicTitle(topicId, messages);
        });

        expect(updateTopicSpy).toHaveBeenCalledWith(topicId, { title: '简单问候' });
      });

      it('restores the previous title when generation returns nothing', async () => {
        const result = await seedTopic('');
        const updateTopicSpy = vi.spyOn(result.current, 'internal_updateTopic');
        const updateTitleSpy = vi.spyOn(result.current, 'internal_updateTopicTitleInSummary');

        vi.spyOn(aiChatService, 'generateJSON').mockResolvedValue({
          data: { title: '  ' },
          tracingId: 'tracing-1',
        } as any);

        await act(async () => {
          await result.current.summaryTopicTitle(topicId, messages);
        });

        expect(updateTopicSpy).not.toHaveBeenCalled();
        expect(updateTitleSpy).toHaveBeenLastCalledWith(topicId, '');
      });

      it('restores the previous title when generation throws', async () => {
        const result = await seedTopic('');
        const updateTopicSpy = vi.spyOn(result.current, 'internal_updateTopic');
        const updateTitleSpy = vi.spyOn(result.current, 'internal_updateTopicTitleInSummary');

        vi.spyOn(aiChatService, 'generateJSON').mockRejectedValue(new Error('provider down'));
        vi.spyOn(console, 'error').mockImplementation(() => {});

        await act(async () => {
          await result.current.summaryTopicTitle(topicId, messages);
        });

        expect(updateTopicSpy).not.toHaveBeenCalled();
        expect(updateTitleSpy).toHaveBeenLastCalledWith(topicId, '');
      });
    });
  });

  describe('autoRenameTopicTitle', () => {
    it('should auto-rename the topic title based on the messages', async () => {
      const { result } = renderHook(() => useChatStore());
      const topicId = 'topic-1';
      const activeAgentId = 'test-session-id';
      const messages = [{ id: 'message-1', content: 'Hello' }] as UIChatMessage[];

      await act(async () => {
        useChatStore.setState({ activeAgentId });
      });

      const getMessagesSpy = vi.spyOn(messageService, 'getMessages').mockResolvedValue(messages);
      const summaryTopicTitleSpy = vi.spyOn(result.current, 'summaryTopicTitle');

      await act(async () => {
        await result.current.autoRenameTopicTitle(topicId);
      });

      expect(getMessagesSpy).toHaveBeenCalledWith({ agentId: activeAgentId, topicId });
      expect(summaryTopicTitleSpy).toHaveBeenCalledWith(topicId, messages);
    });
  });
});
