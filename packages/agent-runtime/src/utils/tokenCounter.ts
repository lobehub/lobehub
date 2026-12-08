import {
  countContextTokens,
  DEFAULT_DRIFT_MULTIPLIER,
  planAttachmentPreviews,
} from '@lobechat/context-engine';
import type { MessageContextAccounting, UIChatMessage } from '@lobechat/types';

/**
 * Options for token counting and compression threshold calculation
 */
export interface TokenCountOptions {
  /**
   * Optional drift multiplier override forwarded to {@link countContextTokens}.
   * Default {@link DEFAULT_DRIFT_MULTIPLIER} (1.25).
   */
  driftMultiplier?: number;
  /** Model's max context window token count */
  maxWindowToken?: number;
  /**
   * Minimum adjusted tokens of genuinely compressible history required before
   * triggering compression. Prevents per-step thrashing when an uncompressible
   * baseline (e.g. an oversized latest user message or large tool manifests)
   * already sits above the compression threshold.
   */
  minCompressibleTokens?: number;
  /** Threshold ratio for triggering compression, default 0.5 */
  thresholdRatio?: number;
  /**
   * Optional top-level tool definitions for the upcoming LLM call. When
   * provided, tool definition tokens are counted toward the budget — matches
   * what the provider actually charges. Pass the same `tools` array that will
   * be sent in the request payload.
   */
  tools?: unknown[];
}

/** Default max context window (128k tokens) */
export const DEFAULT_MAX_CONTEXT = 128_000;

/** Default threshold ratio (50% of max context) */
export const DEFAULT_THRESHOLD_RATIO = 0.5;

/** Default minimum compressible history ratio relative to compression threshold */
export const DEFAULT_MIN_COMPRESSIBLE_RATIO = 0.15;

/** Default minimum compressible history floor in tokens */
export const DEFAULT_MIN_COMPRESSIBLE_TOKENS = 8_000;

/**
 * Calculate the compression threshold based on max context window
 */
export function getCompressionThreshold(options: TokenCountOptions = {}): number {
  const maxContext = options.maxWindowToken ?? DEFAULT_MAX_CONTEXT;
  const ratio = options.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO;
  return Math.floor(maxContext * ratio);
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
   * (excluding the preserved latest user message and a single existing summary)
   * meets the minimum compressible token floor.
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
    const compressibleRawTotal = sumCompressibleRawTokens(messages, accounting.messages);
    const minCompressibleTokens = getMinCompressibleTokens(threshold, options);
    needsCompression = Math.ceil(compressibleRawTotal * driftMultiplier) >= minCompressibleTokens;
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

  let needsCompression = adjustedTotal > threshold;
  if (needsCompression) {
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
    const minCompressibleTokens = getMinCompressibleTokens(threshold, options);
    needsCompression =
      Math.ceil(effectiveCompressibleRaw * driftMultiplier) >= minCompressibleTokens;
  }

  return {
    currentTokenCount,
    needsCompression,
    threshold,
  };
}
