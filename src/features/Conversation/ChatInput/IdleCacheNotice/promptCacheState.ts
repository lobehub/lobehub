import { estimateChatCostFromTokens } from '@lobechat/model-runtime/estimateChatCost';
import type { LobeAgentChatConfig, MessagePromptCache, UIChatMessage } from '@lobechat/types';
import { resolveToolMode } from '@lobechat/types';
import type { Pricing } from 'model-bank';

/**
 * The extra cost of the next reply, over what it costs with a warm cache, that is worth
 * interrupting the user about. Below it the re-read costs cents, and a notice after every idle
 * pause would teach the user to ignore it.
 */
export const IDLE_CACHE_NOTICE_MIN_EXTRA_USD = 0.25;

/**
 * The share of the model's context window the conversation needs before the notice shows. A
 * conversation filling a small part of the window re-reads about as much as any ordinary turn,
 * so a fresh conversation would not be meaningfully cheaper.
 */
export const IDLE_CACHE_NOTICE_MIN_CONTEXT_SHARE = 0.2;

/** What the latest reply left in the provider prompt cache. */
export interface PromptCacheSnapshot {
  /**
   * Tokens the next request re-sends before the draft: the latest request's input plus the
   * reply it produced, which becomes part of the history.
   */
  contextTokens: number;
  /**
   * Epoch milliseconds at which the provider is expected to drop the cache. Absent when the server
   * recorded no cache lifetime for the reply (no caching requested, no cache hit yet, or an
   * implicit cache of a family without a known lifetime).
   */
  expiresAt?: number;
  /** The latest request's input, which a warm cache serves at the cache-read price. */
  inputTokens: number;
  /** Id of the reply the snapshot describes; a dismissal holds until a newer reply. */
  messageId: string;
  model?: string;
  provider?: string;
  /** Recorded cache lifetime in seconds; absent together with `expiresAt`. */
  ttlSeconds?: number;
}

const getUsage = (message: UIChatMessage) => message.usage ?? message.metadata?.usage;

/**
 * Ids of the DB messages on the branch the conversation shows: the rendered rows plus the
 * messages folded into them (assistant group blocks, group members). Inactive branches are absent.
 */
export const collectDisplayedMessageIds = (displayMessages: UIChatMessage[]): Set<string> => {
  const ids = new Set<string>();
  const visit = (message: UIChatMessage) => {
    ids.add(message.id);
    for (const child of message.children ?? []) ids.add(child.id);
    for (const member of (message as { members?: UIChatMessage[] }).members ?? []) visit(member);
  };
  for (const message of displayMessages) visit(message);
  return ids;
};

/**
 * Reads the prompt cache the conversation's latest reply left.
 *
 * Use when:
 * - Deciding whether the next reply re-reads the whole conversation at the full input price.
 *
 * Expects:
 * - `messages` are the conversation's flat DB messages in send order. They include replies on
 *   branches the user switched away from, so `activeIds` (see {@link collectDisplayedMessageIds})
 *   limits the scan to the branch the next reply continues.
 *
 * Returns:
 * - The snapshot of the latest assistant message with recorded usage. User or tool messages and
 *   usage-less replies after it (a failed or aborted run) are skipped, since that run never
 *   reached the cache. Its lifetime fields are absent when the server recorded none: a model
 *   switch still re-reads the whole conversation, so its size alone matters there.
 */
export const getPromptCacheSnapshot = (
  messages: UIChatMessage[],
  activeIds: ReadonlySet<string>,
): PromptCacheSnapshot | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'assistant' || !activeIds.has(message.id)) continue;

    const usage = getUsage(message);
    const inputTokens = usage?.totalInputTokens;
    if (!usage || !inputTokens) continue;

    const promptCache: MessagePromptCache | undefined = message.metadata?.promptCache;

    return {
      contextTokens: inputTokens + (usage.totalOutputTokens ?? 0),
      inputTokens,
      messageId: message.id,
      model: message.model ?? undefined,
      provider: message.provider ?? undefined,
      ...(promptCache && {
        expiresAt: promptCache.requestStartedAt + promptCache.ttlSeconds * 1000,
        ttlSeconds: promptCache.ttlSeconds,
      }),
    };
  }

  return;
};

/**
 * Pricing lookup value for the cache-write price of a lifetime (Anthropic prices `5m` and `1h`).
 * An unknown lifetime prices as the default `5m` write.
 */
export const toTTLLookup = (ttlSeconds?: number) =>
  ttlSeconds !== undefined && ttlSeconds >= 3600 ? '1h' : '5m';

/**
 * Why the next reply cannot read the prompt cache the latest reply left:
 * - `expired`: the conversation sat idle past the cache lifetime.
 * - `modelChanged`: the user switched models; a model never reads another model's cache.
 * - `toolsChanged`: the agent's tools changed; providers cache the tool list ahead of the
 *   conversation, so the whole cached prefix no longer matches.
 */
export type CacheBreakReason = 'expired' | 'modelChanged' | 'toolsChanged';

export interface CacheBreakInput {
  /** Model the next reply uses. */
  model?: string;
  /** Epoch milliseconds. */
  now: number;
  /** Provider the next reply uses. */
  provider?: string;
  snapshot: PromptCacheSnapshot;
  /** The agent's tools differ from the ones the latest reply was sent with. */
  toolsChanged: boolean;
}

/** Whether the next reply runs on another model than the latest reply; `false` when unknown. */
export const isModelChanged = ({
  model,
  provider,
  snapshot,
}: Pick<CacheBreakInput, 'model' | 'provider' | 'snapshot'>): boolean =>
  !!snapshot.model &&
  !!model &&
  (snapshot.model !== model ||
    (!!snapshot.provider && !!provider && snapshot.provider !== provider));

/**
 * Resolves why the next reply re-reads the whole conversation at the full input price.
 *
 * Returns:
 * - `modelChanged` whenever the model changed, with or without a recorded lifetime: the new model
 *   starts without a cache either way.
 * - `expired` or `toolsChanged` only for a reply with a recorded lifetime. Without one nothing
 *   shows the conversation was cached, so neither can be said to make the next reply cost more.
 * - `undefined` while the cache is still usable.
 */
export const getCacheBreakReason = (input: CacheBreakInput): CacheBreakReason | undefined => {
  const { now, snapshot, toolsChanged } = input;
  if (isModelChanged(input)) return 'modelChanged';
  if (snapshot.expiresAt === undefined) return;
  if (now >= snapshot.expiresAt) return 'expired';
  if (toolsChanged) return 'toolsChanged';
  return;
};

/** Order-independent key of an agent's tool ids, compared between replies. */
export const toToolsKey = (toolIds: readonly string[]) => [...toolIds].sort().join('\n');

/**
 * The chatConfig settings the server resolves a request's tools from, as entries of a tools key:
 * memory and web browsing are switched on and off here rather than in the plugin list. Each is
 * normalized the way the runtime reads it, so choosing an option that is already in effect (an
 * unset search mode is `auto`) is not a tool change.
 */
export const toChatConfigToolsEntries = (
  chatConfig?: {
    enableAgentMode?: boolean;
    memory?: { enabled?: boolean };
    searchMode?: string;
    skillActivateMode?: string;
    toolMode?: LobeAgentChatConfig['toolMode'];
    useModelBuiltinSearch?: boolean;
  } | null,
): string[] => [
  `chatConfig.memory:${chatConfig?.memory?.enabled ?? false}`,
  `chatConfig.searchMode:${chatConfig?.searchMode ?? 'auto'}`,
  `chatConfig.skillActivateMode:${chatConfig?.skillActivateMode === 'manual' ? 'manual' : 'auto'}`,
  `chatConfig.toolMode:${resolveToolMode(chatConfig)}`,
  `chatConfig.useModelBuiltinSearch:${chatConfig?.useModelBuiltinSearch ?? false}`,
];

/** Replies whose tools are remembered; older ones belong to conversations long left behind. */
export const MAX_TOOLS_BASELINES = 20;

/**
 * Records the tools a reply was sent with: the first tools seen after it. A reply already recorded
 * keeps its tools, so leaving the conversation, editing the agent's tools elsewhere and coming back
 * still compares against what the reply used. The Conversation store is shared across topics, which
 * is why each reply keeps its own entry.
 *
 * Returns the same object when nothing changed, so callers can skip the store write.
 */
export const recordToolsBaseline = (
  baselines: Readonly<Record<string, string>>,
  messageId: string,
  toolsKey: string,
): Readonly<Record<string, string>> => {
  if (messageId in baselines) return baselines;

  const entries = [...Object.entries(baselines), [messageId, toolsKey] as const];
  return Object.fromEntries(entries.slice(-MAX_TOOLS_BASELINES));
};

export interface NextReplyCostEstimate {
  /** The next reply after the cache expired: the whole history is written to the cache again. */
  coldCost: number;
  /** The same reply while the cache is warm: the history is read from the cache. */
  warmCost: number;
}

/**
 * Estimates the next reply's cost with a warm and with an expired prompt cache.
 *
 * Both include the same estimated output, so the difference is only the re-read. `undefined`
 * when the model has no price. After a model switch the latest reply's cache lifetime belongs to
 * the old model; the new model's request writes at its default lifetime.
 */
export const estimateNextReplyCost = (
  snapshot: PromptCacheSnapshot,
  pricing: Pricing | undefined,
  maxOutputTokens?: number,
  { modelChanged }: { modelChanged?: boolean } = {},
): NextReplyCostEstimate | undefined => {
  const ttl = toTTLLookup(modelChanged ? undefined : snapshot.ttlSeconds);
  const options = { lookupParams: { ttl } };
  const estimate = (readTokens: number) =>
    estimateChatCostFromTokens(
      pricing,
      {
        maxOutputTokens,
        promptCache: { readTokens, writesUncached: true },
        textTokens: snapshot.contextTokens,
      },
      options,
    )?.estimatedCost;

  const warmCost = estimate(snapshot.inputTokens);
  const coldCost = estimate(0);
  if (warmCost === undefined || coldCost === undefined) return;

  return { coldCost, warmCost };
};

/**
 * Whether a lost cache is worth a notice: re-reading costs at least
 * {@link IDLE_CACHE_NOTICE_MIN_EXTRA_USD} more than a warm reply, and the conversation fills at least
 * {@link IDLE_CACHE_NOTICE_MIN_CONTEXT_SHARE} of the model's window. A model whose card states no
 * window stays quiet: without it a fresh conversation cannot be shown to be meaningfully cheaper.
 */
export const isIdleCacheNoticeworthy = (
  snapshot: PromptCacheSnapshot,
  cost: NextReplyCostEstimate,
  contextWindowTokens?: number,
): boolean => {
  if (
    !contextWindowTokens ||
    snapshot.contextTokens / contextWindowTokens < IDLE_CACHE_NOTICE_MIN_CONTEXT_SHARE
  )
    return false;

  return cost.coldCost - cost.warmCost >= IDLE_CACHE_NOTICE_MIN_EXTRA_USD;
};
