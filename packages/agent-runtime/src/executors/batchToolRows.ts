import type { ChatToolPayload } from '@lobechat/types';

import type { ToolRunResult } from '../transport';
import type { AgentState } from '../types';
import { isBlockedBeforeExecution, toolResultMetadata } from './toolPersistence';

/** A tool result the batch executor wrote to its own row. */
export interface BatchToolRow {
  result: ToolRunResult;
  resultBlocked?: boolean;
  toolCall: ChatToolPayload;
  toolMessageId: string;
}

/**
 * True when `messages` holds an entry with no DB id: a non-persisted
 * (ephemeral / suppressed) message that a DB read cannot reconstruct. Mirrors
 * the server's `hasNonPersistedMessage`, which keeps such working sets in Redis
 * instead of rehydrating them.
 */
export const hasNonPersistedMessage = (messages: unknown): boolean =>
  Array.isArray(messages) &&
  messages.some((m) => m && typeof m === 'object' && (m as any).role && !(m as any).id);

/**
 * The tool message the batch wrote, in the shape a DB read returns for it:
 * the same fields `createToolMessage` / `updateExistingToolMessage` persist,
 * minus the raw Work payload, which the server read strips too
 * (`omitToolWorkRegistration`): it belongs in Work storage, not in the run's
 * message list or its trace.
 */
const toToolMessage = ({ result, resultBlocked, toolCall, toolMessageId }: BatchToolRow) => {
  const { toolWorkRegistration: _work, ...metadata } = toolResultMetadata(result);
  return {
    content: result.content,
    id: toolMessageId,
    metadata,
    plugin: toolCall,
    pluginError: result.error ?? null,
    ...((isBlockedBeforeExecution(result) || resultBlocked) && {
      pluginIntervention: { rejectedReason: result.state?.reason, status: 'rejected' },
    }),
    pluginState: result.state ?? {},
    role: 'tool' as const,
    tool_call_id: toolCall.id,
  };
};

/**
 * Put the batch's tool rows into the pre-batch messages: replace the row with
 * the same id (an approval placeholder the batch filled in place) and append
 * the rest in call order. Matching is by row id only: `tool_call_id` is
 * provider-supplied and can repeat across turns.
 */
export const withBatchToolRows = (
  messages: AgentState['messages'],
  rows: BatchToolRow[],
): AgentState['messages'] => {
  const next = [...messages];
  for (const row of rows) {
    const message = toToolMessage(row);
    const index = next.findIndex((existing) => existing?.id === message.id);
    if (index >= 0) next[index] = message;
    else next.push(message);
  }
  return next;
};
