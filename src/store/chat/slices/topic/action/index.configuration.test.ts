import { toast } from '@lobehub/ui';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { Mock } from 'vitest';
import { describe, expect, it, vi } from 'vitest';

import { mutate } from '@/libs/swr';
import { topicService } from '@/services/topic';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import type { ChatTopic } from '@/types/topic';

import { useChatStore } from '../../../store';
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
  describe('updateTopicModel', () => {
    // The Agent Builder panels render a whole conversation for a builtin agent
    // while the page's activeAgentId still points at the agent being edited, so
    // the topic being switched lives in another `topicDataMap` bucket.
    const BUILDER_KEY = topicMapKey({ agentId: 'builder-agent' });

    const seedBuilderTopic = () => {
      act(() => {
        useChatStore.setState({
          activeAgentId: 'edited-agent',
          activeTopicId: 'builder-topic',
          topicDataMap: {
            [BUILDER_KEY]: {
              currentPage: 0,
              hasMore: false,
              items: [
                {
                  id: 'builder-topic',
                  model: 'glm-5.2',
                  provider: 'lobehub',
                  title: 'Builder chat',
                } as ChatTopic,
              ],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });
    };

    it('applies the switch to the bucket that owns the topic', async () => {
      const { result } = renderHook(() => useChatStore());
      vi.spyOn(topicService, 'updateTopicModel').mockResolvedValue(undefined as any);
      seedBuilderTopic();

      await act(async () => {
        await result.current.updateTopicModel('builder-topic', {
          model: 'deepseek-v4-flash',
          provider: 'lobehub',
        });
      });

      expect(useChatStore.getState().topicDataMap[BUILDER_KEY].items[0]).toMatchObject({
        model: 'deepseek-v4-flash',
        provider: 'lobehub',
      });
    });

    it('revalidates the owning bucket instead of the active agent bucket', async () => {
      const { result } = renderHook(() => useChatStore());
      vi.spyOn(topicService, 'updateTopicModel').mockResolvedValue(undefined as any);
      (mutate as Mock).mockClear();
      seedBuilderTopic();

      await act(async () => {
        await result.current.updateTopicModel('builder-topic', {
          model: 'deepseek-v4-flash',
          provider: 'lobehub',
        });
      });

      const matcherFn = (mutate as Mock).mock.calls[0][0];
      expect(matcherFn(topicListSyncKey(BUILDER_KEY))).toBe(true);
      expect(matcherFn(topicListSyncKey(topicMapKey({ agentId: 'edited-agent' })))).toBe(false);
    });

    it('writes model and the re-pinned reasoning config in one request', async () => {
      const { result } = renderHook(() => useChatStore());
      const spy = vi.spyOn(topicService, 'updateTopicModel').mockResolvedValue(undefined as any);
      seedBuilderTopic();
      act(() => {
        useChatStore.setState({
          internal_resolveTopicReasoningSnapshot: vi
            .fn()
            .mockResolvedValue({ reasoningEffort: 'high' }),
        });
      });

      await act(async () => {
        await result.current.updateTopicModel('builder-topic', {
          model: 'deepseek-v4-flash',
          provider: 'lobehub',
        });
      });

      expect(spy).toHaveBeenCalledWith('builder-topic', {
        metadata: { reasoningConfig: { reasoningEffort: 'high' } },
        model: 'deepseek-v4-flash',
        provider: 'lobehub',
      });
      expect(useChatStore.getState().topicDataMap[BUILDER_KEY].items[0]).toMatchObject({
        metadata: { reasoningConfig: { reasoningEffort: 'high' } },
        model: 'deepseek-v4-flash',
      });
    });

    it('drops the previous pin when the new model has no reasoning params', async () => {
      const { result } = renderHook(() => useChatStore());
      const spy = vi.spyOn(topicService, 'updateTopicModel').mockResolvedValue(undefined as any);
      seedBuilderTopic();
      act(() => {
        const key = BUILDER_KEY;
        const state = useChatStore.getState();
        useChatStore.setState({
          internal_resolveTopicReasoningSnapshot: vi.fn().mockResolvedValue(undefined),
          topicDataMap: {
            [key]: {
              ...state.topicDataMap[key],
              items: [
                {
                  ...state.topicDataMap[key].items[0],
                  metadata: {
                    reasoningConfig: { reasoningEffort: 'max' },
                    workingDirectory: '/w',
                  },
                },
              ],
            },
          },
        });
      });

      await act(async () => {
        await result.current.updateTopicModel('builder-topic', {
          model: 'plain-model',
          provider: 'lobehub',
        });
      });

      expect(spy).toHaveBeenCalledWith('builder-topic', {
        metadata: undefined,
        model: 'plain-model',
        provider: 'lobehub',
      });
      expect(useChatStore.getState().topicDataMap[BUILDER_KEY].items[0].metadata).toEqual({
        workingDirectory: '/w',
      });
    });
  });

  describe('updateTopicHeteroPin', () => {
    const KEY = topicMapKey({ agentId: 'hetero-agent' });
    const seed = () => {
      act(() => {
        useChatStore.setState({
          activeAgentId: 'hetero-agent',
          activeTopicId: 'hetero-topic',
          topicDataMap: {
            [KEY]: {
              currentPage: 0,
              hasMore: false,
              items: [
                {
                  id: 'hetero-topic',
                  metadata: { heteroEffort: 'high' },
                  model: 'old-model',
                  provider: 'codex',
                  title: 'Hetero',
                } as ChatTopic,
              ],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });
    };

    it('writes model and effort reset in one request', async () => {
      const { result } = renderHook(() => useChatStore());
      const spy = vi.spyOn(topicService, 'updateTopicModel').mockResolvedValue(undefined as any);
      seed();

      await act(async () => {
        await result.current.updateTopicHeteroPin('hetero-topic', {
          effort: 'default',
          model: 'new-model',
          provider: 'codex',
        });
      });

      expect(spy).toHaveBeenCalledWith('hetero-topic', {
        metadata: { heteroEffort: 'default' },
        model: 'new-model',
        provider: 'codex',
      });
    });

    it('writes a speed-only selection to topic metadata without a model write', async () => {
      const { result } = renderHook(() => useChatStore());
      const modelSpy = vi.spyOn(topicService, 'updateTopicModel');
      const metadataSpy = vi
        .spyOn(topicService, 'updateTopicMetadata')
        .mockResolvedValue(undefined as any);
      vi.spyOn(result.current, 'refreshTopic').mockResolvedValue(undefined);
      seed();

      await act(async () => {
        await result.current.updateTopicHeteroPin('hetero-topic', {
          provider: 'codex',
          speed: 'fast',
        });
      });

      expect(modelSpy).not.toHaveBeenCalled();
      expect(metadataSpy).toHaveBeenCalledWith('hetero-topic', { heteroSpeed: 'fast' });
      expect(useChatStore.getState().topicDataMap[KEY]?.items[0].metadata).toEqual({
        heteroEffort: 'high',
        heteroSpeed: 'fast',
      });
    });

    it.each(['heterogeneous', 'api'] as const)(
      'preserves the latest effort when a %s model write finishes later',
      async (kind) => {
        seed();
        let finishModel!: () => void;
        const modelPending = new Promise<void>((resolve) => {
          finishModel = resolve;
        });
        let persistedEffort = 'high';
        const modelSpy = vi.spyOn(topicService, 'updateTopicModel').mockImplementation((() =>
          modelPending.then(() => {
            persistedEffort = 'default';
            return [];
          })) as any);
        vi.spyOn(topicService, 'updateTopicMetadata').mockImplementation((async () => {
          persistedEffort = 'low';
          return [];
        }) as any);
        vi.spyOn(
          useChatStore.getState(),
          'internal_resolveTopicReasoningSnapshot',
        ).mockResolvedValue({ reasoningEffort: 'high' });
        let modelWrite!: Promise<void>;
        act(() => {
          modelWrite =
            kind === 'heterogeneous'
              ? useChatStore.getState().updateTopicHeteroPin('hetero-topic', {
                  model: 'new-model',
                  provider: 'codex',
                  effort: 'default',
                })
              : useChatStore
                  .getState()
                  .updateTopicModel('hetero-topic', { model: 'new-model', provider: 'openai' });
        });
        await waitFor(() => expect(modelSpy).toHaveBeenCalledTimes(1));
        let effortWrite!: Promise<void>;
        act(() => {
          effortWrite =
            kind === 'heterogeneous'
              ? useChatStore.getState().updateTopicHeteroEffort('hetero-topic', 'low')
              : useChatStore
                  .getState()
                  .updateTopicReasoningConfig('hetero-topic', { reasoningEffort: 'low' });
        });
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        await act(async () => {
          finishModel();
          await Promise.all([modelWrite, effortWrite]);
        });
        expect(persistedEffort).toBe('low');
        expect(useChatStore.getState().topicEffortUpdatingIds).not.toContain('hetero-topic');
      },
    );

    it('restores the persisted topic after a model pin fails', async () => {
      seed();
      const saved = useChatStore.getState().topicDataMap[KEY];
      vi.spyOn(topicService, 'updateTopicModel').mockRejectedValue(new Error('offline'));
      const refresh = vi
        .spyOn(useChatStore.getState(), 'refreshTopic')
        .mockImplementation(async () => {
          useChatStore.setState({ topicDataMap: { [KEY]: saved } });
        });
      await act(async () => {
        await expect(
          useChatStore.getState().updateTopicHeteroPin('hetero-topic', {
            model: 'new-model',
            provider: 'codex',
            effort: 'low',
          }),
        ).rejects.toThrow('offline');
      });
      expect(refresh).toHaveBeenCalledWith(KEY);
      expect(useChatStore.getState().topicDataMap[KEY]?.items[0].model).toBe('old-model');
      expect(toast.error).toHaveBeenCalled();
    });

    it.each(['model', 'effort'])(
      'rolls back a failed %s pin even when revalidation fails',
      async (kind) => {
        seed();
        const previous = useChatStore.getState().topicDataMap[KEY]?.items[0];
        vi.spyOn(topicService, 'updateTopicModel').mockRejectedValue(new Error('write failed'));
        vi.spyOn(topicService, 'updateTopicMetadata').mockRejectedValue(new Error('write failed'));
        vi.spyOn(useChatStore.getState(), 'refreshTopic').mockRejectedValue(
          new Error('refresh failed'),
        );
        await act(async () => {
          await expect(
            useChatStore.getState().updateTopicHeteroPin('hetero-topic', {
              ...(kind === 'model' ? { model: 'new-model' } : {}),
              provider: 'codex',
              effort: 'low',
            }),
          ).rejects.toThrow('write failed');
        });
        const restored = useChatStore.getState().topicDataMap[KEY]?.items[0];
        expect(restored?.model).toEqual(previous?.model);
        expect(restored?.metadata).toEqual(previous?.metadata);
        expect(toast.error).toHaveBeenCalled();
      },
    );

    it('writes only the effort when no model is selected', async () => {
      const { result } = renderHook(() => useChatStore());
      const updateTopicSpy = vi
        .spyOn(topicService, 'updateTopic')
        .mockResolvedValue(undefined as any);
      const metadataSpy = vi
        .spyOn(topicService, 'updateTopicMetadata')
        .mockResolvedValue(undefined as any);
      seed();

      await act(async () => {
        await result.current.updateTopicHeteroPin('hetero-topic', {
          effort: 'low',
          provider: 'codex',
        });
      });

      expect(updateTopicSpy).not.toHaveBeenCalled();
      expect(metadataSpy).toHaveBeenCalledWith('hetero-topic', { heteroEffort: 'low' });
    });
  });

  describe('updateTopicReasoningConfig', () => {
    const KEY = topicMapKey({ agentId: 'agent-1' });
    const seedTopic = () => {
      const timestamp = Date.now();
      act(() => {
        useChatStore.setState({
          activeAgentId: 'agent-1',
          activeTopicId: 'topic-1',
          topicDataMap: {
            [KEY]: {
              currentPage: 0,
              hasMore: false,
              items: [
                {
                  id: 'topic-1',
                  metadata: {
                    reasoningConfig: { reasoningEffort: 'low', reasoningMode: 'standard' },
                  },
                  createdAt: timestamp,
                  updatedAt: timestamp,
                  title: 'Topic',
                } satisfies ChatTopic,
              ],
              pageSize: 20,
              total: 1,
            },
          },
        });
      });
    };

    it('routes through the new harness only after the irreversible upgrade succeeds', async () => {
      seedTopic();
      const current = () => useChatStore.getState().topicDataMap[KEY]?.items[0].metadata;
      const request = vi.spyOn(topicService, 'updateTopicMetadata').mockImplementationOnce(() => {
        expect(current()?.harness).toBeUndefined();
        throw new Error('refused');
      });
      const upgrade = () =>
        useChatStore.getState().updateTopicMetadata('topic-1', { harness: 'go-v1' });
      await expect(upgrade()).rejects.toThrow('refused');
      expect(current()?.harness).toBeUndefined();
      request.mockResolvedValueOnce([]);
      vi.spyOn(useChatStore.getState(), 'refreshTopic').mockRejectedValueOnce(
        new Error('refresh failed'),
      );
      await act(upgrade);
      expect(current()).toMatchObject({
        harness: 'go-v1',
        reasoningConfig: { reasoningEffort: 'low' },
      });
    });

    it('keeps a persisted effort when only the follow-up refresh fails', async () => {
      seedTopic();
      vi.spyOn(topicService, 'updateTopicMetadata').mockResolvedValue([]);
      vi.spyOn(useChatStore.getState(), 'refreshTopic').mockRejectedValue(
        new Error('refresh failed'),
      );
      await act(async () => {
        await expect(
          useChatStore
            .getState()
            .updateTopicReasoningConfig('topic-1', { reasoningEffort: 'high' }),
        ).rejects.toThrow('refresh failed');
      });
      expect(useChatStore.getState().topicDataMap[KEY]?.items[0].metadata?.reasoningConfig).toEqual(
        {
          reasoningEffort: 'high',
          reasoningMode: 'standard',
        },
      );
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('serializes consecutive selections through persistence and refresh', async () => {
      seedTopic();
      let finishFirst!: () => void;
      const firstWrite = new Promise<void>((resolve) => {
        finishFirst = resolve;
      });
      const spy = vi
        .spyOn(topicService, 'updateTopicMetadata')
        .mockImplementationOnce((async () => {
          await firstWrite;
          return [];
        }) as any)
        .mockResolvedValue([]);
      let first!: Promise<void>;
      let second!: Promise<void>;
      act(() => {
        first = useChatStore
          .getState()
          .updateTopicReasoningConfig('topic-1', { reasoningEffort: 'high' });
        second = useChatStore
          .getState()
          .updateTopicReasoningConfig('topic-1', { reasoningMode: 'pro' });
      });
      await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      expect(useChatStore.getState().topicEffortUpdatingIds).toContain('topic-1');
      await act(async () => {
        finishFirst();
        await Promise.all([first, second]);
      });
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy).toHaveBeenLastCalledWith('topic-1', {
        reasoningConfig: { reasoningEffort: 'high', reasoningMode: 'pro' },
      });
      expect(useChatStore.getState().topicEffortUpdatingIds).not.toContain('topic-1');
    });

    it('releases the updating state after failure and accepts another selection', async () => {
      seedTopic();
      const spy = vi
        .spyOn(topicService, 'updateTopicMetadata')
        .mockRejectedValueOnce(new Error('failed'))
        .mockResolvedValue([]);
      await act(async () => {
        await expect(
          useChatStore
            .getState()
            .updateTopicReasoningConfig('topic-1', { reasoningEffort: 'high' }),
        ).rejects.toThrow('failed');
      });
      expect(useChatStore.getState().topicEffortUpdatingIds).not.toContain('topic-1');
      await act(async () => {
        await useChatStore
          .getState()
          .updateTopicReasoningConfig('topic-1', { reasoningEffort: 'medium' });
      });
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it('merges the patch over the current topic pin', async () => {
      const { result } = renderHook(() => useChatStore());
      const spy = vi.spyOn(topicService, 'updateTopicMetadata').mockResolvedValue(undefined as any);
      seedTopic();

      await act(async () => {
        await result.current.updateTopicReasoningConfig('topic-1', { reasoningEffort: 'high' });
      });

      expect(spy).toHaveBeenCalledWith('topic-1', {
        reasoningConfig: { reasoningEffort: 'high', reasoningMode: 'standard' },
      });
    });

    it('revalidates and toasts when the pin cannot be saved', async () => {
      const { result } = renderHook(() => useChatStore());
      vi.spyOn(topicService, 'updateTopicMetadata').mockRejectedValue(new Error('offline'));
      seedTopic();
      const refreshTopic = vi.fn();
      act(() => {
        useChatStore.setState({ refreshTopic });
      });

      await expect(
        result.current.updateTopicReasoningConfig('topic-1', { reasoningEffort: 'high' }),
      ).rejects.toThrow('offline');

      expect(refreshTopic).toHaveBeenCalledWith(KEY);
      expect(toast.error).toHaveBeenCalled();
    });
  });
});

describe('Topic metadata save failures', () => {
  const key = topicMapKey({ agentId: 'agent-metadata' });
  const previous = { heteroSessionId: 'session-a' };
  const selected = { heteroSessionId: 'session-b' };
  const setup = () => {
    useChatStore.setState({
      activeAgentId: 'agent-metadata',
      topicDataMap: {
        [key]: {
          items: [
            {
              id: 'topic-metadata',
              title: 'A',
              createdAt: 1,
              updatedAt: 1,
              favorite: false,
              metadata: previous,
            },
          ],
          currentPage: 1,
          hasMore: false,
          pageSize: 20,
          total: 1,
        },
      },
    });
    vi.spyOn(useChatStore.getState(), 'refreshTopic').mockRejectedValue(new Error('offline'));
  };

  it('restores the previous metadata if the mutation fails while offline', async () => {
    setup();
    vi.spyOn(topicService, 'updateTopicMetadata').mockRejectedValueOnce(new Error('offline'));
    await expect(
      useChatStore.getState().updateTopicMetadata('topic-metadata', selected),
    ).rejects.toThrow('offline');
    expect(useChatStore.getState().topicDataMap[key].items[0].metadata).toEqual(previous);
  });

  it('keeps the saved metadata if only revalidation fails', async () => {
    setup();
    vi.spyOn(topicService, 'updateTopicMetadata').mockResolvedValueOnce([]);
    await useChatStore.getState().updateTopicMetadata('topic-metadata', selected);
    expect(useChatStore.getState().topicDataMap[key].items[0].metadata).toEqual(selected);
  });
});
