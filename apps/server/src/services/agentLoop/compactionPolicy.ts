import {
  COLD_CACHE_MIN_COMPRESSIBLE_TOKENS,
  type CompressionCacheSignal,
  type CompressionTransport,
  getCompressibleTokensBeyondTail,
  getCompressionBudgetPayload,
  getCompressionThresholdFor,
  resolveCompressionCacheSignal,
  resolveLatestRequestGapMs,
  shouldCompressAfterContextBuild,
  shouldCompressOnColdCache,
} from '@lobechat/agent-runtime';
import { DEFAULT_DRIFT_MULTIPLIER, planAttachmentPreviews } from '@lobechat/context-engine';
import type { MessageContextAccounting, UIChatMessage } from '@lobechat/types';

import type { ModelMessage } from '@/server/modules/AgentLoop/proto/loop_pb';

import type { FrozenContext } from './frozenContext';

type Config = NonNullable<FrozenContext['compression']>;
type Tools = unknown[] | undefined;

/**
 * Files to send as a preview. The set only grows: a file that shrank once
 * stays short, so a later step never rewrites the cached prefix again.
 */
export function previewedFiles(
  config: Config,
  messages: UIChatMessage[],
  tools: Tools,
  kept: string[] = [],
) {
  const { previewFileIds } = planAttachmentPreviews({
    messages,
    threshold: getCompressionThresholdFor(config, messages),
    tools,
  });
  return [...new Set([...kept, ...previewFileIds])];
}

/** A cheap bound that spares short conversations a second look at their rows.
 * No text has more tokens than characters. */
export function fitsWithoutReading(config: Config, tokens: number) {
  return (
    tokens * DEFAULT_DRIFT_MULTIPLIER <=
    Math.min(getCompressionThresholdFor(config, []), COLD_CACHE_MIN_COMPRESSIBLE_TOKENS)
  );
}

/** The estimated size at which the next request starts to compact, or nothing
 * when the agent turned that off. */
export function compactionPoint(config: Config, history: Pick<ModelMessage, 'content'>[]) {
  if (!config.enabled) return;
  // A summarized conversation may grow further before it is summarized again.
  const summaries = history
    .filter(({ content }) => content.includes('<compressed_history_summary>'))
    .map(({ content }) => ({ content, role: 'compressedGroup' }));
  return Math.floor(getCompressionThresholdFor(config, summaries) / DEFAULT_DRIFT_MULTIPLIER);
}

export type Compaction =
  | { kind: 'preview' }
  | {
      kind: 'summary';
      cache: CompressionCacheSignal;
      cheapModelOnly: boolean;
      currentTokenCount: number;
      keepRecentTokens?: number;
    };

/** The legacy decision about one assembled request, with its thresholds. */
export async function chooseCompaction(input: {
  accounting: MessageContextAccounting;
  config: Config;
  /** The conversation in the shape the legacy runtime reads it. */
  messages: UIChatMessage[];
  model: string;
  previewFileIds?: string[];
  provider: string;
  tools: Tools;
  transport: CompressionTransport;
}): Promise<Compaction | undefined> {
  const { accounting, config, messages, model, provider, tools, transport } = input;
  const kept = input.previewFileIds ?? [];
  if (previewedFiles(config, messages, tools, kept).length > kept.length)
    return { kind: 'preview' };
  const options = getCompressionBudgetPayload(config, messages);
  if (!options) return;
  const check = { contextAccounting: accounting, messages, options, previewFileIds: kept };
  const { currentTokenCount, needsCompression, threshold } = shouldCompressAfterContextBuild(check);
  const cache = resolveCompressionCacheSignal({ messages, model, provider });
  const cheapModelOnly =
    !needsCompression &&
    (await shouldCompressOnColdCache({
      cache,
      compressibleTokens: () => getCompressibleTokensBeyondTail(check),
      compressionTransport: transport,
      latestRequestGapMs: resolveLatestRequestGapMs({ messages }),
      mainModel: { model, provider },
      threshold,
      thresholdOptions: options,
    }));
  if (!needsCompression && !cheapModelOnly) return;
  return {
    kind: 'summary',
    cache,
    cheapModelOnly,
    currentTokenCount,
    keepRecentTokens: options.keepRecentTokens,
  };
}
