import type { LoopContext, LoopContextAttempt } from '@lobechat/types';

import { type LoopClient, type LoopPreviewQuery, LoopRequestError } from '@/services/agentLoop';

export interface LoopBudgetDetails {
  attempts?: LoopContextAttempt[];
  generation?: number;
  historyRev?: number;
  last?: LoopContext;
  moreAttempts?: boolean;
  preview: LoopContext;
}

/** A branched conversation may also contain earlier main-topic messages. The
 * topic-level settled marker does not identify which thread produced it. */
export const branchOperation = (
  messages: readonly {
    role: string;
    metadata?: { copied?: boolean; operationId?: string } | null;
    topicId?: string | null;
    threadId?: string | null;
  }[],
  topicId?: string | null,
  threadId?: string | null,
) => {
  if (!topicId) return;
  return messages.findLast(
    (message) =>
      message.role === 'assistant' &&
      !!message.metadata?.operationId &&
      !message.metadata.copied &&
      message.topicId === topicId &&
      (message.threadId ?? null) === (threadId ?? null),
  )?.metadata?.operationId;
};

/** The live projection can be preparing its next call. That does not erase the
 * previous confirmed dispatch. Callers scope the previous value to one owner,
 * workspace, topic, branch and operation; authorization errors clear it. */
export const confirmedBudget = (
  value: LoopBudgetDetails,
  previous?: LoopBudgetDetails,
): LoopBudgetDetails => {
  const disposition = value.last?.disposition;
  if (value.last && (!disposition || disposition === 'sent' || disposition === 'rejected'))
    return value;
  return { ...value, last: value.generation === previous?.generation ? previous?.last : undefined };
};
export const isContextCommand = (text: string) => text.trim() === '/context';

/** Mirrors internal/plan's utf8-struct-v1 user-message count. Iterate code points, not UTF-16 units. */
export const draftTokens = (text: string) => {
  if (!text.trim() || isContextCommand(text)) return 0;
  let quarters = 0;
  for (const char of text) {
    if (char.codePointAt(0)! > 127) quarters += 4;
    else if (char === '"' || char === '\\' || char < ' ') quarters += 2;
    else quarters++;
  }
  // The role "user" and the structural cost of a message add four tokens.
  return Math.ceil(quarters / 4) + 4;
};

/** Input capacity and the point where existing history must be compressed
 * answer different questions. Do not infer a threshold from the window. */
export const inputCapacity = (value: LoopContext, hasPendingMedia = false) => {
  if (
    !value.window ||
    value.unknown?.includes('window') ||
    value.unknown?.includes('media_tokens') ||
    hasPendingMedia
  )
    return;
  const threshold = value.compressionThreshold;
  return {
    percent: Math.round((value.input / value.window) * 1000) / 10,
    beforeCompression: threshold === undefined ? undefined : Math.max(0, threshold - value.input),
    available: Math.max(0, value.remaining),
  };
};

export const includeDraft = (preview: LoopContext, text: string) => {
  const amount = draftTokens(text);
  if (!amount) return preview;
  const remaining = preview.remaining - amount;
  return {
    ...preview,
    estimated: true,
    compression:
      preview.compressionThreshold !== undefined &&
      preview.input + amount > preview.compressionThreshold
        ? 'may_compress'
        : preview.compression,
    input: preview.input + amount,
    remaining,
    overage: Math.max(0, -remaining),
    sections: [...preview.sections, { estimated: true, id: 'draft', label: '', tokens: amount }],
  };
};

export const readLoopContext = async (
  client: Pick<LoopClient, 'preview' | 'context'>,
  query: LoopPreviewQuery,
  operationId?: string,
  signal?: AbortSignal,
  active = false,
): Promise<LoopBudgetDetails> => {
  if (!operationId) return { preview: await client.preview(query, signal) };
  let summary;
  try {
    summary = await client.context(operationId, signal);
  } catch (error) {
    // A topic upgraded before its first Go run can still point at a legacy operation.
    if (!(error instanceof LoopRequestError) || error.status !== 404 || signal?.aborted)
      throw error;
    return { preview: await client.preview(query, signal) };
  }
  if (summary.operationId !== operationId) throw new Error('Unexpected context summary');
  // A settled operation predates any later manual compaction, edit or deletion.
  // Retain its usage as evidence, but read today's branch for the next request.
  if (
    active &&
    summary.preview.provider === query.provider &&
    summary.preview.model === query.model
  )
    return summary;
  return { ...summary, preview: await client.preview(query, signal) };
};
