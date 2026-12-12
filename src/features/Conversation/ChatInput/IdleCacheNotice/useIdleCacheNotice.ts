import { parsePluginEntry } from '@lobechat/types';
import { useEffect, useMemo, useState } from 'react';

import { useBusinessModelPricing } from '@/business/client/hooks/useBusinessModelPricing';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

import { useComposerDraftBus } from '../../composerDraftBus';
import { dataSelectors, messageStateSelectors, useConversationStore } from '../../store';
import { useEffectiveConversationModelConfig } from '../../store/utils/effectiveModel';
import { isMainComposer } from './isMainComposer';
import type {
  CacheBreakReason,
  NextReplyCostEstimate,
  PromptCacheSnapshot,
} from './promptCacheState';
import {
  collectDisplayedMessageIds,
  estimateNextReplyCost,
  getCacheBreakReason,
  getPromptCacheSnapshot,
  isIdleCacheNoticeworthy,
  isModelChanged,
  recordToolsBaseline,
  toChatConfigToolsEntries,
  toToolsKey,
} from './promptCacheState';

/** `setTimeout` stores its delay as a signed 32-bit integer; a longer one fires at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

interface CacheBreakState {
  /** Context window of the model the next reply uses, when its card states one. */
  contextWindowTokens?: number;
  /** Next-reply cost on that model with a usable and with a lost cache, priced at what the user pays. */
  cost?: NextReplyCostEstimate;
  /** Why the next reply cannot read the cache the latest reply left; `undefined` while it can. */
  reason?: CacheBreakReason;
  snapshot: PromptCacheSnapshot;
}

/**
 * The tools key of the conversation's agent, `undefined` until its config has loaded: an empty list
 * from a config still in flight would read as a tool change once it arrives.
 */
const useAgentToolsKey = (): string | undefined => {
  const context = useConversationStore((s) => s.context);
  const agentId = context.subAgentId ?? context.agentId;

  // Every mode counts, not only pinned tools: turning a built-in tool to auto or off in the agent's
  // settings changes the tools the next request carries just as pinning one does.
  return useAgentStore((s) => {
    const config = agentId ? s.agentMap[agentId] : undefined;
    if (!config) return;

    return toToolsKey([
      ...(config.plugins ?? []).map((entry) => {
        const { identifier, mode } = parsePluginEntry(entry);
        return `${identifier}:${mode}`;
      }),
      // Memory, web browsing, the tool mode and skill activation are switched in chatConfig, not
      // in the plugin list, and the server resolves the request's tools from them too.
      ...toChatConfigToolsEntries(config.chatConfig),
    ]);
  });
};

/**
 * The latest reply, the model the next reply uses, and why that reply cannot read the cache the
 * latest one left. Re-evaluated when the cache lifetime passes.
 */
const useCacheBreakState = (): CacheBreakState | undefined => {
  const dbMessages = useConversationStore(dataSelectors.dbMessages);
  const displayMessages = useConversationStore(dataSelectors.displayMessages);
  const context = useConversationStore((s) => s.context);
  const [toolsBaselines, setToolsBaselines] = useConversationStore((s) => [
    s.promptCacheToolsBaselines,
    s.setPromptCacheToolsBaselines,
  ]);
  const { model, provider } = useEffectiveConversationModelConfig(context);
  const snapshot = useMemo(
    () => getPromptCacheSnapshot(dbMessages, collectDisplayedMessageIds(displayMessages)),
    [dbMessages, displayMessages],
  );
  const toolsKey = useAgentToolsKey();
  const messageId = snapshot?.messageId;

  // The first tools seen after a reply are the ones it was sent with; later edits differ from them.
  useEffect(() => {
    if (!messageId || toolsKey === undefined) return;
    const next = recordToolsBaseline(toolsBaselines, messageId, toolsKey);
    if (next !== toolsBaselines) setToolsBaselines(next);
  }, [messageId, setToolsBaselines, toolsBaselines, toolsKey]);

  const [now, setNow] = useState(() => Date.now());
  const expiresAt = snapshot?.expiresAt;
  useEffect(() => {
    if (expiresAt === undefined) return;

    const current = Date.now();
    setNow(current);
    if (current >= expiresAt) return;

    // One timer to the expiry instead of a ticking clock: nothing on screen counts down.
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(expiresAt - current + 1000, MAX_TIMEOUT_MS),
    );
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const baselineToolsKey = messageId ? toolsBaselines[messageId] : undefined;
  const toolsChanged =
    baselineToolsKey !== undefined && toolsKey !== undefined && toolsKey !== baselineToolsKey;
  const reason = snapshot
    ? getCacheBreakReason({ model, now, provider, snapshot, toolsChanged })
    : undefined;

  const modelCard = useAiInfraStore((s) =>
    snapshot && model && provider ? aiModelSelectors.getModelCard(model, provider)(s) : undefined,
  );
  const resolvePricing = useBusinessModelPricing();
  const pricing = modelCard
    ? resolvePricing({ model, pricing: modelCard.pricing, provider })
    : undefined;

  const modelChanged = !!snapshot && isModelChanged({ model, provider, snapshot });
  const cost = useMemo(
    () =>
      snapshot && pricing
        ? estimateNextReplyCost(snapshot, pricing, modelCard?.maxOutput, { modelChanged })
        : undefined,
    [modelCard?.maxOutput, modelChanged, pricing, snapshot],
  );
  const contextWindowTokens = modelCard?.contextWindowTokens;

  return useMemo(
    () => (snapshot ? { contextWindowTokens, cost, reason, snapshot } : undefined),
    [contextWindowTokens, cost, reason, snapshot],
  );
};

export interface PromptCacheState {
  /** Context window of the conversation's model, when its card states one. */
  contextWindowTokens?: number;
  /** Next-reply cost with a warm and with an expired cache, priced at what the user pays. */
  cost?: NextReplyCostEstimate;
  /**
   * The next request cannot read the cache the latest reply left: the provider has most likely
   * dropped it, or the agent's tools changed since that reply.
   */
  expired: boolean;
  snapshot: PromptCacheSnapshot;
}

/**
 * The prompt cache the conversation's latest reply left, re-evaluated when it expires.
 *
 * `undefined` when the latest reply recorded no cache lifetime, or when the conversation's model
 * has changed since: another model never shares the old model's cache, so the snapshot says
 * nothing about the next reply.
 */
export const usePromptCacheState = (): PromptCacheState | undefined => {
  const state = useCacheBreakState();
  const context = useConversationStore((s) => s.context);
  const { model, provider } = useEffectiveConversationModelConfig(context);

  // A snapshot without a model cannot be shown to share the next reply's cache.
  const sameModel =
    !!state &&
    !!model &&
    state.snapshot.model === model &&
    !isModelChanged({ model, provider, snapshot: state.snapshot });

  return useMemo(
    () =>
      state && sameModel && state.snapshot.expiresAt !== undefined
        ? {
            contextWindowTokens: state.contextWindowTokens,
            cost: state.cost,
            expired: state.reason === 'expired' || state.reason === 'toolsChanged',
            snapshot: state.snapshot,
          }
        : undefined,
    [sameModel, state],
  );
};

/** Identifies one notice for dismissal: the reply it is about and why its cache was lost. */
export const toIdleCacheNoticeKey = (messageId: string, reason: CacheBreakReason) =>
  `${messageId}:${reason}`;

export interface IdleCacheNotice {
  cost: NextReplyCostEstimate;
  reason: CacheBreakReason;
  snapshot: PromptCacheSnapshot;
}

/**
 * The prompt-cache notice to show above the composer, or `undefined`.
 *
 * It shows once the next reply can no longer read the latest reply's cache (it expired, the user
 * switched models, or the agent's tools changed) and re-reading the conversation costs enough more
 * than a cached reply (see {@link isIdleCacheNoticeworthy}). It stays hidden while a reply is
 * generating, outside the main chat composer (see {@link isMainComposer}), for external agents
 * (whose runtimes own their own cache), and after the user closed it for this reply and reason.
 */
export const useIdleCacheNotice = (): IdleCacheNotice | undefined => {
  const state = useCacheBreakState();
  const context = useConversationStore((s) => s.context);
  const [isGenerating, isInputLoading, dismissedKeys] = useConversationStore((s) => [
    messageStateSelectors.isAIGenerating(s),
    messageStateSelectors.isInputLoading(s),
    s.dismissedIdleCacheNoticeKeys,
  ]);
  const busAttached = useComposerDraftBus((s) => s.attached);
  const busContextKey = useComposerDraftBus((s) => s.contextKey);
  const agentId = context.subAgentId ?? context.agentId;
  const isHeterogeneousAgent = useAgentStore((s) =>
    agentByIdSelectors.isAgentHeterogeneousById(agentId)(s),
  );
  if (!state?.reason || !state.cost) return;
  if (isGenerating || isInputLoading || isHeterogeneousAgent) return;
  if (!isMainComposer(context, { attached: busAttached, contextKey: busContextKey })) return;
  if (dismissedKeys.includes(toIdleCacheNoticeKey(state.snapshot.messageId, state.reason))) return;
  if (!isIdleCacheNoticeworthy(state.snapshot, state.cost, state.contextWindowTokens)) return;

  return { cost: state.cost, reason: state.reason, snapshot: state.snapshot };
};
