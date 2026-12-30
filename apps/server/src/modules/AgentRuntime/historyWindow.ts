import type { QueryMessageParams } from '@lobechat/types';

/**
 * Mainline rows the agent runtime reads into model context, for every read that
 * replaces `state.messages`. Each step re-reads the topic, so a window holding
 * exactly the newest `pageSize` rows drops its oldest round every few steps and
 * the provider's prompt cache misses on the whole history. Trimming in chunks
 * keeps the window's oldest row fixed until the topic has grown by
 * `stableHeadChunkSize` rows, and never loads more rows than `pageSize`.
 */
export const RUNTIME_HISTORY_WINDOW = {
  pageSize: 1000,
  stableHeadChunkSize: 250,
} as const satisfies Pick<QueryMessageParams, 'pageSize' | 'stableHeadChunkSize'>;
