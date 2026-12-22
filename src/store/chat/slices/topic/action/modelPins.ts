import {
  type ChatTopicMetadata,
  type HeterogeneousReasoningEffort,
  type HeterogeneousSpeedMode,
} from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { t } from 'i18next';
import type { AiModelReasoningConfig } from 'model-bank';

import { topicService } from '@/services/topic';
import { getAiInfraStoreState } from '@/store/aiInfra';
import { aiModelSelectors } from '@/store/aiInfra/slices/aiModel/selectors';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
import { setNamespace } from '@/utils/storeDebug';

import { topicSelectors } from '../selectors';
import type { TopicActionContext } from './types';

const n = setNamespace('t');

export const createTopicModelPins = ({ get, set }: TopicActionContext) => {
  /**
   * Pin a model to a topic by writing the top-level `topics.model`/`provider`
   * columns (the config source of truth), NOT metadata. Called when the user
   * switches model while a topic is active so each topic keeps its own model
   * (see the ChatInput Model control); generation + ChatInput display read it
   * back via `topicSelectors.getTopicModelById`.
   */
  const updateTopicModel = async (
    id: string,
    { model, provider }: { model: string; provider: string },
  ): Promise<void> => {
    await enqueueTopicEffortWrite(id, async () => {
      // The effort pin belongs to the model it was taken for (the param names
      // are model-specific), so switching model re-snapshots it from the user's
      // config for the new model — same "remembers what it started with" rule.
      const reasoningConfig = await get().internal_resolveTopicReasoningSnapshot({
        model,
        provider,
      });
      await writeTopicModelPin(id, {
        metadata: reasoningConfig ? { reasoningConfig } : undefined,
        model,
        provider,
      });
    });
  };

  /**
   * Model + pin land in one server write (`topic.updateTopicModel`) so a run or
   * a concurrent switch can never see the new model with the old model's pin.
   * Optimistically mirrors the server merge: `reasoningConfig` is replaced,
   * `heteroEffort` and `heteroSpeed` only when given.
   */
  const writeTopicModelPin = async (
    id: string,
    value: {
      metadata?: Pick<ChatTopicMetadata, 'heteroEffort' | 'heteroSpeed' | 'reasoningConfig'>;
      model: string;
      provider: string;
    },
  ): Promise<void> => {
    const { activeAgentId, activeGroupId } = get();
    const containerKey =
      topicSelectors.getTopicContainerKeyById(id)(get()) ??
      topicMapKey({ agentId: activeAgentId, groupId: activeGroupId });
    const previous = topicSelectors.getTopicById(id)(get());
    const { reasoningConfig: _stale, ...rest } = previous?.metadata ?? {};
    get().internal_dispatchTopic({
      containerKey,
      id,
      type: 'updateTopic',
      value: {
        metadata: { ...rest, ...value.metadata },
        model: value.model,
        provider: value.provider,
      },
    });

    try {
      await topicService.updateTopicModel(id, value);
    } catch (error) {
      if (previous) {
        get().internal_dispatchTopic({
          containerKey,
          id,
          type: 'updateTopic',
          value: {
            model: previous.model,
            provider: previous.provider,
            metadata: previous.metadata,
          },
        });
      }
      await recoverTopicPinWrite(containerKey, error);
    }
    await get().refreshTopic(containerKey);
  };

  /**
   * Resolve the user-level reasoning config to pin for `model`, fetching it when
   * not cached yet. Returns `undefined` for models without reasoning extend
   * params (nothing to pin).
   */
  const internal_resolveTopicReasoningSnapshot = async ({
    model,
    provider,
  }: {
    model: string;
    provider: string;
  }): Promise<AiModelReasoningConfig | undefined> => {
    const aiInfraStore = getAiInfraStoreState();
    if (!aiModelSelectors.isModelHasReasoningControls(model, provider)(aiInfraStore)) return;

    await aiInfraStore.ensureModelReasoningConfig(model, provider);
    return aiModelSelectors.modelReasoningPin(model, provider)(getAiInfraStoreState());
  };

  /**
   * Change the reasoning effort / mode of one topic without touching the
   * user-level model-instance config. The patch is merged over the topic's
   * current pin (seeded with `base` — normally the user-level config — when the
   * topic has no pin yet), so a topic that only ever changed its effort still
   * keeps the user's reasoning mode.
   */
  const updateTopicReasoningConfig = async (
    id: string,
    patch: AiModelReasoningConfig,
    base?: AiModelReasoningConfig,
  ): Promise<void> => {
    await enqueueTopicEffortWrite(id, async () => {
      const current = topicSelectors.getTopicById(id)(get())?.metadata?.reasoningConfig;
      await writeTopicEffortPin(id, {
        reasoningConfig: { ...(current ?? base), ...patch },
      });
    });
  };

  /** Pin a heterogeneous agent's reasoning effort to one topic (`metadata.heteroEffort`). */
  const updateTopicHeteroEffort = async (
    id: string,
    effort: HeterogeneousReasoningEffort,
  ): Promise<void> => {
    await enqueueTopicEffortWrite(id, () => writeTopicEffortPin(id, { heteroEffort: effort }));
  };

  /**
   * Apply a heterogeneous (Claude Code / Codex) model, effort and speed
   * selection to one topic. When the selector pairs a model switch with an
   * effort or speed reset (the new model does not support it) everything lands
   * in the same write, so the topic never carries a model with a pin it cannot run.
   */
  const updateTopicHeteroPin = async (
    id: string,
    {
      effort,
      model,
      provider,
      speed,
    }: {
      effort?: HeterogeneousReasoningEffort;
      model?: string;
      provider: string;
      speed?: HeterogeneousSpeedMode;
    },
  ): Promise<void> => {
    const metadata: Pick<ChatTopicMetadata, 'heteroEffort' | 'heteroSpeed'> = {
      ...(effort === undefined ? {} : { heteroEffort: effort }),
      ...(speed === undefined ? {} : { heteroSpeed: speed }),
    };
    const hasMetadata = Object.keys(metadata).length > 0;
    if (model === undefined && !hasMetadata) return;

    /** Model resets and later effort/speed selections must share one persistence order. */
    await enqueueTopicEffortWrite(id, () =>
      model === undefined
        ? writeTopicEffortPin(id, metadata)
        : writeTopicModelPin(id, {
            metadata: hasMetadata ? metadata : undefined,
            model,
            provider,
          }),
    );
  };

  const topicEffortWrites = new Map<string, Promise<void>>();

  /** Serialize the full optimistic write/RPC/refresh cycle so earlier selections cannot land last. */
  const enqueueTopicEffortWrite = async (id: string, write: () => Promise<void>): Promise<void> => {
    const previous = topicEffortWrites.get(id);
    /** Failures already revalidate and toast; a rejected write must not poison the next selection. */
    const pending = (previous ? previous.catch(() => {}) : Promise.resolve()).then(write);
    topicEffortWrites.set(id, pending);
    set(
      (s) => ({
        topicEffortUpdatingIds: s.topicEffortUpdatingIds.includes(id)
          ? s.topicEffortUpdatingIds
          : [...s.topicEffortUpdatingIds, id],
      }),
      false,
      n('topicEffort/start'),
    );
    try {
      await pending;
    } finally {
      if (topicEffortWrites.get(id) === pending) {
        topicEffortWrites.delete(id);
        set(
          (s) => ({ topicEffortUpdatingIds: s.topicEffortUpdatingIds.filter((key) => key !== id) }),
          false,
          n('topicEffort/end'),
        );
      }
    }
  };

  /**
   * `updateTopicMetadata` shows the new value optimistically and has no
   * rollback, so a failed effort write would leave the picker (and client-side
   * generation) on a value that was never persisted. Revalidate and tell the
   * user, mirroring `updateModelReasoningConfig` for the user-level default.
   */
  const writeTopicEffortPin = async (
    id: string,
    metadata: Pick<ChatTopicMetadata, 'heteroEffort' | 'heteroSpeed' | 'reasoningConfig'>,
  ): Promise<void> => {
    const { activeAgentId, activeGroupId } = get();
    const containerKey =
      topicSelectors.getTopicContainerKeyById(id)(get()) ??
      topicMapKey({ agentId: activeAgentId, groupId: activeGroupId });
    const previous = topicSelectors.getTopicById(id)(get());
    if (!previous) return;
    get().internal_dispatchTopic({
      containerKey,
      id,
      type: 'updateTopic',
      value: { metadata: { ...previous.metadata, ...metadata } },
    });
    try {
      await topicService.updateTopicMetadata(id, metadata);
    } catch (error) {
      if (previous) {
        get().internal_dispatchTopic({
          containerKey,
          id,
          type: 'updateTopic',
          value: { metadata: previous.metadata },
        });
      }
      await recoverTopicPinWrite(containerKey, error);
    }
    await get().refreshTopic(containerKey);
  };

  /** Local rollback must survive an offline refresh and preserve the original write failure. */
  const recoverTopicPinWrite = async (
    containerKey: string | undefined,
    error: unknown,
  ): Promise<never> => {
    toast.error(t('reasoningEffort.updateFailed', { ns: 'chat' }));
    try {
      await get().refreshTopic(containerKey);
    } catch (refreshError) {
      console.error('[topicPin] Failed to revalidate after rollback:', refreshError);
    }
    throw error;
  };

  return {
    updateTopicModel,
    internal_resolveTopicReasoningSnapshot,
    updateTopicReasoningConfig,
    updateTopicHeteroEffort,
    updateTopicHeteroPin,
  };
};
