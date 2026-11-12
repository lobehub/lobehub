import {
  countContextTokens,
  DEFAULT_DRIFT_MULTIPLIER,
  planAttachmentPreviews,
} from '@lobechat/context-engine';
import type { MessageContextAccounting, UIChatMessage } from '@lobechat/types';

import { findCompressionCutIndex } from './compressionCutPoint';

/**
 * Options for token counting and compression threshold calculation
 */
export interface TokenCountOptions {
  /**
   * Optional drift multiplier override forwarded to {@link countContextTokens}.
   * Default {@link DEFAULT_DRIFT_MULTIPLIER} (1.25).
   */
  driftMultiplier?: number;
  /**
   * Resolved raw-token budget of recent history `compress_context` keeps
   * verbatim after the cut point (see {@link getKeepRecentTokens}). The tail that
   * cut actually keeps is not compressible, so it is subtracted from the
   * compressible history before the {@link TokenCountOptions.minCompressibleTokens}
   * floor is applied.
   * Default 0 (no kept tail).
   */
  keepRecentTokens?: number;
  /**
   * The model's real context window. Callers resolve it, including a window the
   * user set on a custom or edited model; this module never reads the database.
   */
  maxWindowToken?: number;
  /**
   * Minimum adjusted tokens of genuinely compressible history required before
   * triggering compression. Prevents per-step thrashing when an uncompressible
   * baseline (e.g. an oversized latest user message or large tool manifests)
   * already sits above the compression threshold.
   */
  minCompressibleTokens?: number;
  /** The model card's own compression ratio (model-bank `compressionThresholdRatio`). */
  modelThresholdRatio?: number;
  /** Caller override for the ratio; wins over {@link modelThresholdRatio}. */
  thresholdRatio?: number;
  /**
   * Optional top-level tool definitions for the upcoming LLM call. When
   * provided, tool definition tokens are counted toward the budget — matches
   * what the provider actually charges. Pass the same `tools` array that will
   * be sent in the request payload.
   */
  tools?: unknown[];
}

/**
 * Context window assumed when neither the user's model row nor the model card
 * names one (1M tokens, what current mainstream models ship with).
 */
export const DEFAULT_MAX_CONTEXT = 1_000_000;

/** Default threshold ratio (50% of max context) */
export const DEFAULT_THRESHOLD_RATIO = 0.5;

/** Default minimum compressible history ratio relative to compression threshold */
export const DEFAULT_MIN_COMPRESSIBLE_RATIO = 0.15;

/** Default minimum compressible history floor in tokens */
export const DEFAULT_MIN_COMPRESSIBLE_TOKENS = 8_000;

/** Default raw-token budget of recent history kept verbatim across a compression. */
export const DEFAULT_KEEP_RECENT_TOKENS = 8_000;

/** The kept tail never exceeds this share of the compression threshold. */
export const MAX_KEEP_RECENT_RATIO = 0.15;

/** A compression ratio in (0, 1]; anything else counts as unset. */
export const isUsableCompressionRatio = (ratio: number | undefined): ratio is number =>
  typeof ratio === 'number' && Number.isFinite(ratio) && ratio > 0 && ratio <= 1;

const isUsableWindow = (window: number | undefined): window is number =>
  typeof window === 'number' && Number.isFinite(window) && window > 0;

/**
 * Calculate the compression threshold.
 *
 * Window: the caller's real window, else {@link DEFAULT_MAX_CONTEXT}.
 * Ratio: caller override, else the model's own ratio, else
 * {@link DEFAULT_THRESHOLD_RATIO}. Out-of-range values fall through to the next.
 */
export function getCompressionThreshold(options: TokenCountOptions = {}): number {
  // A model row may store 0 for "not set"; that must not become a 0 threshold.
  const maxContext = isUsableWindow(options.maxWindowToken)
    ? options.maxWindowToken
    : DEFAULT_MAX_CONTEXT;
  const ratio = [options.thresholdRatio, options.modelThresholdRatio].find(
    isUsableCompressionRatio,
  );
  return Math.floor(maxContext * (ratio ?? DEFAULT_THRESHOLD_RATIO));
}

/**
 * Calculate the minimum compressible history tokens required before compression fires.
 *
 * Scales with the compression threshold (15%, floor 8k) while staying capped at
 * 50% of the threshold so small windows remain compressible.
 */
export function getMinCompressibleTokens(
  threshold: number,
  options: Pick<TokenCountOptions, 'minCompressibleTokens'> = {},
): number {
  if (options.minCompressibleTokens !== undefined) {
    return Math.max(0, options.minCompressibleTokens);
  }

  const scaledFloor = Math.max(
    Math.floor(threshold * DEFAULT_MIN_COMPRESSIBLE_RATIO),
    DEFAULT_MIN_COMPRESSIBLE_TOKENS,
  );
  return Math.min(scaledFloor, Math.floor(threshold * 0.5));
}

/**
 * Resolve how many raw tokens of recent history compression keeps verbatim.
 *
 * Uses the configured value (default {@link DEFAULT_KEEP_RECENT_TOKENS}) capped
 * at {@link MAX_KEEP_RECENT_RATIO} of the compression threshold, so a small
 * window still frees most of its budget when it compresses.
 */
export function getKeepRecentTokens(threshold: number, configured?: number): number {
  const requested = Math.max(0, configured ?? DEFAULT_KEEP_RECENT_TOKENS);
  return Math.min(requested, Math.floor(threshold * MAX_KEEP_RECENT_RATIO));
}

const findLatestUserIndex = (messages: UIChatMessage[]): number =>
  messages.findLastIndex((message) => message.role === 'user');

/**
 * Raw tokens of the compressible rows `compress_context` would keep verbatim.
 *
 * Runs the same cut as the executor rather than assuming the full
 * `keepRecentTokens` budget: when the newest step alone exceeds the budget the
 * cut keeps nothing, and a tool call may pull the cut later than the budget
 * allows, so subtracting the budget would skip a compression that frees enough.
 * The latest user message is excluded, matching {@link sumCompressibleRawTokens}.
 */
function sumKeptTailRawTokens(
  messages: UIChatMessage[],
  messageBreakdowns: ReadonlyArray<{ total: number }>,
  keepRecentTokens = 0,
): number {
  if (keepRecentTokens <= 0) return 0;

  const rowIndexes = messages.flatMap((message, index) =>
    message.role === 'compressedGroup' ? [] : [index],
  );
  const cutIndex = findCompressionCutIndex(
    rowIndexes.map((index) => messages[index]),
    keepRecentTokens,
  );
  const latestUserIndex = findLatestUserIndex(messages);

  let rawTotal = 0;
  for (const index of rowIndexes.slice(cutIndex)) {
    if (index !== latestUserIndex) rawTotal += messageBreakdowns[index]?.total ?? 0;
  }
  return rawTotal;
}

/**
 * Sum the raw tokens of messages that compression can actually shrink, reusing
 * per-message totals already computed by `planAttachmentPreviews`.
 *
 * `compress_context` keeps the latest `user` message verbatim so the active
 * prompt is never summarized away, and re-summarizing a single existing
 * `compressedGroup` without enough new history yields no meaningful reduction.
 * Multiple `compressedGroup` entries stay eligible so they can still be merged.
 */
function sumCompressibleRawTokens(
  messages: UIChatMessage[],
  messageBreakdowns: ReadonlyArray<{ total: number }>,
): number {
  let latestUserIndex = -1;
  let compressedGroupCount = 0;
  let singleExistingSummaryIndex = -1;

  for (let i = 0; i < messages.length; i++) {
    const role = messages[i].role;
    if (role === 'user') {
      latestUserIndex = i;
    } else if (role === 'compressedGroup') {
      compressedGroupCount += 1;
      singleExistingSummaryIndex = compressedGroupCount === 1 ? i : -1;
    }
  }

  let rawTotal = 0;
  for (let i = 0; i < messages.length; i++) {
    if (i === latestUserIndex || i === singleExistingSummaryIndex) continue;
    rawTotal += messageBreakdowns[i]?.total ?? 0;
  }

  return rawTotal;
}

/**
 * Result of compression check
 */
export interface CompressionCheckResult {
  /**
   * Attachments to send as a preview plus file id because the request with
   * every attachment inlined exceeds the threshold. Pass them to the context
   * engine with the `call_llm` payload.
   */
  attachmentPreviewFileIds: string[];
  /**
   * Best raw estimate of current input tokens (sum of message content +
   * tool calls + reasoning + tool_call_id + tool definitions).
   */
  currentTokenCount: number;
  /**
   * `true` when `adjustedTokenCount > threshold` and the compressible history
   * (excluding the preserved latest user message, a single existing summary and
   * the kept recent tail) meets the minimum compressible token floor.
   */
  needsCompression: boolean;
  /** Compression threshold (`maxWindowToken × thresholdRatio`) */
  threshold: number;
}

/**
 * Check if messages need compression based on token count.
 *
 * Uses {@link countContextTokens} under the hood, so the input estimate
 * accounts for tool calls, reasoning, and tool definitions in addition to
 * `content` (see for the calibration data). Attachments are previewed first
 * once the full request exceeds the threshold (see {@link planAttachmentPreviews}),
 * so attachments alone never trigger compression; the estimate reflects the
 * planned previews.
 */
export function shouldCompress(
  messages: UIChatMessage[],
  options: TokenCountOptions = {},
): CompressionCheckResult {
  const threshold = getCompressionThreshold(options);
  const driftMultiplier = options.driftMultiplier ?? DEFAULT_DRIFT_MULTIPLIER;
  const { accounting, previewFileIds } = planAttachmentPreviews({
    driftMultiplier,
    messages,
    threshold,
    tools: options.tools,
  });

  let needsCompression = accounting.adjustedTotal > threshold;
  if (needsCompression) {
    const compressibleBeyondTail = Math.max(
      0,
      sumCompressibleRawTokens(messages, accounting.messages) -
        sumKeptTailRawTokens(messages, accounting.messages, options.keepRecentTokens),
    );
    needsCompression = hasEnoughCompressibleHistory(compressibleBeyondTail, threshold, {
      ...options,
      driftMultiplier,
    });
  }

  return {
    attachmentPreviewFileIds: [...previewFileIds],
    currentTokenCount: accounting.rawTotal,
    needsCompression,
    threshold,
  };
}

export interface PostContextCompressionCheckInput {
  /** Final request payload token accounting produced by ContextBuilder.build() */
  contextAccounting: MessageContextAccounting;
  /** Raw conversation messages before context engineering (used to exclude latest user / single summary) */
  messages: UIChatMessage[];
  options?: TokenCountOptions;
  /** Attachment file IDs already planned as previews before context engineering */
  previewFileIds?: readonly string[];
}

/**
 * Raw tokens of history `compress_context` would summarize away: the assembled
 * conversation after context engineering, capped by the genuinely compressible
 * raw messages, minus the recent tail the cut keeps verbatim.
 */
export function getCompressibleTokensBeyondTail({
  contextAccounting,
  messages,
  options = {},
  previewFileIds,
}: PostContextCompressionCheckInput): number {
  // Upper bound from assembled conversation after CE trimming/truncation
  // (excludes uncompressible system injections and top-level tool definitions).
  const assembledConversationRaw = Math.max(
    0,
    contextAccounting.total -
      contextAccounting.system -
      (contextAccounting.bySource.toolDefinition ?? 0),
  );

  // Upper bound from genuinely compressible raw messages (excludes preserved
  // latest user message and a single existing compressedGroup).
  const rawAccounting = countContextTokens({
    messages,
    options: {
      driftMultiplier: 1,
      ...(previewFileIds?.length ? { previewFileIds: new Set(previewFileIds) } : undefined),
    },
  });
  const rawCompressibleTotal = sumCompressibleRawTokens(messages, rawAccounting.messages);
  const effectiveCompressibleRaw = Math.min(assembledConversationRaw, rawCompressibleTotal);
  const keptTail = sumKeptTailRawTokens(messages, rawAccounting.messages, options.keepRecentTokens);

  return Math.max(0, effectiveCompressibleRaw - keptTail);
}

/**
 * Whether the history beyond the kept tail clears the minimum compressible
 * floor, so a compression frees a meaningful share of the threshold.
 */
export function hasEnoughCompressibleHistory(
  compressibleBeyondTail: number,
  threshold: number,
  options: Pick<TokenCountOptions, 'driftMultiplier' | 'minCompressibleTokens'> = {},
): boolean {
  const driftMultiplier = options.driftMultiplier ?? DEFAULT_DRIFT_MULTIPLIER;
  return (
    Math.ceil(compressibleBeyondTail * driftMultiplier) >=
    getMinCompressibleTokens(threshold, options)
  );
}

/**
 * Decide whether to trigger compression using the post-Context-Engine request
 * payload accounting (`contextAccounting`).
 *
 * Unlike {@link shouldCompress}, which estimates raw stored messages before
 * context engineering, this accounts for everything the context engine actually
 * sends: injected system prompts / documents / memory, resolved tool manifests,
 * and reductions from `StaleToolResultTrimProcessor` / `HistoryTruncateProcessor`.
 */
export function shouldCompressAfterContextBuild({
  contextAccounting,
  messages,
  options = {},
  previewFileIds,
}: PostContextCompressionCheckInput): Pick<
  CompressionCheckResult,
  'currentTokenCount' | 'needsCompression' | 'threshold'
> {
  const threshold = getCompressionThreshold(options);
  const driftMultiplier = options.driftMultiplier ?? DEFAULT_DRIFT_MULTIPLIER;
  const currentTokenCount = contextAccounting.total;
  const adjustedTotal = Math.ceil(currentTokenCount * driftMultiplier);

  const needsCompression =
    adjustedTotal > threshold &&
    hasEnoughCompressibleHistory(
      getCompressibleTokensBeyondTail({ contextAccounting, messages, options, previewFileIds }),
      threshold,
      { ...options, driftMultiplier },
    );

  return {
    currentTokenCount,
    needsCompression,
    threshold,
  };
}
