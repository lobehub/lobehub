import type { ChatTopicMetadata } from '@lobechat/types';
import {
  resolveHeterogeneousProviderTopicModel,
  resolveHeterogeneousTopicRuntimeSnapshot,
} from '@lobechat/types';

import { getAgentStoreState } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import { getAiInfraStoreState } from '@/store/aiInfra';
import { aiModelSelectors } from '@/store/aiInfra/slices/aiModel/selectors';
import { pendingHeteroPermissionModeMetadata } from '@/store/chat/heteroPermissionMode';
import { pendingHeteroPlanModeMetadata } from '@/store/chat/heteroPlanMode';
import type { ChatStore } from '@/store/chat/store';
import { getUserStoreState } from '@/store/user';
import { settingsSelectors } from '@/store/user/selectors';

/**
 * Snapshot the given agent's current model/provider so a newly created topic
 * remembers which model it was started with. The snapshot is persisted to the
 * top-level `topics.model`/`provider` columns (the config source of truth) —
 * subsequent model switches while the topic is active overwrite those columns
 * (see `updateTopicModel`), and generation + ChatInput display resolve
 * from them (see `topicSelectors.getTopicModelById`).
 */
export const snapshotAgentModel = (
  agentId?: string | null,
): { model?: string; provider?: string } => {
  if (!agentId) return {};

  const agentState = getAgentStoreState();

  // Heterogeneous topics snapshot the selector value that will be passed to the
  // CLI (including `default`) or the bound API model. This keeps a topic stable
  // when the Agent default changes later.
  const heterogeneousProvider =
    agentByIdSelectors.getAgencyConfigById(agentId)(agentState)?.heterogeneousProvider;
  if (heterogeneousProvider) {
    return (
      resolveHeterogeneousProviderTopicModel(heterogeneousProvider) ??
      (heterogeneousProvider.type ? { provider: heterogeneousProvider.type } : {})
    );
  }

  // Non-hetero: the effective model IS the agent default when nothing is pinned,
  // so snapshotting the defaulted value is intended — it keeps the topic on the
  // model it started with even after the agent default later changes.
  //
  // A first send can beat the agent config hydration, and a row that never
  // picked a model carries none. Both must fall back to the deployment chain
  // (user pick > administrator default > `DEFAULT_AGENT_CONFIG`) rather than
  // pinning the built-in provider into the topic for good — the pin outranks
  // the agent default on every later run.
  const agentConfig = agentSelectors.getAgentConfigById(agentId)(agentState);
  const deploymentDefault = settingsSelectors.defaultAgentConfig(getUserStoreState());

  return {
    model: agentConfig?.model || deploymentDefault.model,
    provider: agentConfig?.provider || deploymentDefault.provider,
  };
};

/**
 * The model a topic created by this send pins, plus the staged model it came from when a blank
 * conversation carried one over from another topic (`pendingNewTopicModel`); otherwise the
 * agent's ({@link snapshotAgentModel}). The staged model is consumed: it describes only the topic
 * this send creates. `pending` is what was consumed, for a send that rolls its topic back. Heterogeneous agents pin their own runtime and never take one.
 */
export const takeNewTopicModel = (
  store: Pick<ChatStore, 'pendingNewTopicModel' | 'setPendingNewTopicModel'>,
  agentId: string | null | undefined,
  createsTopic: boolean,
): {
  carried?: { model: string; provider: string };
  pending?: ChatStore['pendingNewTopicModel'];
  snapshot?: { model?: string; provider?: string };
} => {
  if (!createsTopic) return {};

  const pending = store.pendingNewTopicModel;
  store.setPendingNewTopicModel();
  const heterogeneous =
    !!agentId &&
    !!agentByIdSelectors.getAgencyConfigById(agentId)(getAgentStoreState())?.heterogeneousProvider;
  if (!heterogeneous && agentId && pending?.agentId === agentId) {
    const carried = { model: pending.model, provider: pending.provider };
    return { carried, pending, snapshot: carried };
  }

  return { snapshot: snapshotAgentModel(agentId) };
};

export type TopicReasoningSnapshot = Pick<
  ChatTopicMetadata,
  'heteroEffort' | 'heteroPermissionMode' | 'heteroPlanMode' | 'heteroSpeed' | 'reasoningConfig'
>;

/**
 * Snapshot the reasoning effort that goes with {@link snapshotAgentModel} so a
 * new topic also remembers the effort it was started with (persisted to
 * `topics.metadata.reasoningConfig` / `heteroEffort`, see `ChatTopicMetadata`).
 *
 * - Heterogeneous agents pin the agent's `heterogeneousProvider.effort` and
 *   resolved speed.
 * - API models pin the user's model-instance reasoning config for the
 *   snapshotted model — an empty object when nothing is saved, which pins the
 *   topic to the model's own defaults. Wait for the saved config before
 *   snapshotting; if loading fails, retain the generation fallback instead
 *   of freezing an unverified default.
 *
 * Returns undefined when there is nothing to pin, so callers can spread it
 * into `metadata` without leaving empty keys behind.
 */
export const snapshotAgentReasoning = async (
  agentId: string | null | undefined,
  modelSnapshot: { model?: string; provider?: string },
): Promise<TopicReasoningSnapshot | undefined> => {
  if (!agentId) return undefined;

  const heterogeneousProvider =
    agentByIdSelectors.getAgencyConfigById(agentId)(getAgentStoreState())?.heterogeneousProvider;
  if (heterogeneousProvider) {
    const snapshot = {
      ...resolveHeterogeneousTopicRuntimeSnapshot(heterogeneousProvider),
      // The Claude Code permission mode / Codex Plan switch the new-topic composer showed.
      ...pendingHeteroPermissionModeMetadata(agentId, heterogeneousProvider.type),
      ...pendingHeteroPlanModeMetadata(agentId, heterogeneousProvider.type),
    };
    return Object.keys(snapshot).length === 0 ? undefined : snapshot;
  }

  const { model, provider } = modelSnapshot;
  if (!model || !provider) return undefined;

  /** Creation must settle the saved config before persistence, including a first send after reload. */
  await getAiInfraStoreState().ensureModelReasoningConfig(model, provider);
  const aiInfraState = getAiInfraStoreState();
  if (!aiModelSelectors.isModelHasReasoningControls(model, provider)(aiInfraState)) return;
  if (!aiModelSelectors.isModelReasoningConfigLoaded(model, provider)(aiInfraState)) return;

  return {
    reasoningConfig: aiModelSelectors.modelReasoningConfig(model, provider)(aiInfraState) ?? {},
  };
};
