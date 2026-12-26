import { contextReplayMessageIds } from '@lobechat/context-engine';

import type { AgentState } from '../types';

type RuntimeMessage = AgentState['messages'][number];

const isNonPersistedMessage = (message: any): boolean =>
  !!message && typeof message === 'object' && !!message.role && !message.id;

/**
 * True when `messages` contains an entry with no DB id — a non-persisted
 * (ephemeral / suppressed) message that cannot be reconstructed from a query.
 *
 * The group-member supervisor instruction is the canonical case: it's injected
 * via `suppressUserMessage` + `ephemeralUserMessage`, drives the member's turn,
 * but is deliberately never written as a `role: 'user'` row (so it has a falsy
 * `id`).
 *
 * For such a run the in-memory list is the source of truth from start to end: it
 * is kept in full in Redis (`AgentStateManager`), never replaced at step entry
 * (`queryStepEntryMessages`), and a read made during the run only adds to it
 * ({@link mergePersistedMessages}). Everything that decides between the two
 * modes must share this one definition.
 */
export const hasNonPersistedMessage = (messages: unknown): boolean =>
  Array.isArray(messages) && messages.some(isNonPersistedMessage);

/**
 * Bring what was written to the database during a run into the in-memory list of
 * a run that holds a non-persisted message.
 *
 * Only this run's part of the conversation, the messages after the non-persisted
 * one, is updated:
 * - results of the run's own tool calls are added, or replaced when already held;
 * - user messages stored since the run started (a follow-up that joined it) are added.
 *
 * Everything else stays as it is: the prompt and its position, the history the
 * run started from, and the run's own answers exactly as the model wrote them
 * (tool names, thought signatures). Other runs' answers in the same conversation,
 * such as members replying in parallel, are left out.
 *
 * @param current - The run's in-memory list; must satisfy {@link hasNonPersistedMessage}.
 * @param rows - Stored rows of the conversation, oldest first, not folded for display.
 */
export const mergePersistedMessages = (
  current: AgentState['messages'],
  rows: AgentState['messages'],
): AgentState['messages'] => {
  const merged: RuntimeMessage[] = [...current];
  const promptIndex = merged.findLastIndex(
    (message) => isNonPersistedMessage(message) && message.role === 'user',
  );
  const ownMessages = current.slice(promptIndex + 1);
  const ownIds = new Set(ownMessages.map((message) => message.id));
  const ownCallIds = new Set(
    ownMessages.flatMap((message) =>
      message.role === 'assistant'
        ? [...(message.tools ?? []), ...(message.tool_calls ?? [])].map((call) => call.id)
        : [],
    ),
  );
  // Rows up to here predate the run; those it does not hold were left out on purpose.
  // Compressed history is still found, by its summary. Without any history the run
  // started on an empty conversation, so every row is newer than its prompt.
  const historyIds = new Set(current.slice(0, promptIndex + 1).map((message) => message.id));
  const rowsSinceStart = rows.slice(rows.findLastIndex((row) => historyIds.has(row.id)) + 1);

  // Position of the newest of the run's messages seen so far; a new row goes after it.
  let cursor = promptIndex;
  for (const row of rowsSinceStart) {
    if (ownIds.has(row.id)) {
      const index = merged.findIndex((message) => message.id === row.id);
      if (row.role === 'tool') merged[index] = row;
      cursor = Math.max(cursor, index);
    } else if (row.role === 'user' || (row.role === 'tool' && ownCallIds.has(row.tool_call_id))) {
      merged.splice(++cursor, 0, row);
    }
  }

  return merged;
};

/** Ids of a summary and of every message it covers, including those not loaded into it. */
const summaryMemberIds = (summary: any): string[] => [
  ...contextReplayMessageIds([summary]),
  ...(summary.compressedOmittedIds ?? []),
];

/**
 * Apply a finished compression to the in-memory list of a run that holds a
 * non-persisted message: each summary takes the place of the messages it covers,
 * and everything else, the prompt included, stays where and as it was.
 *
 * A message is only removed when a summary is known to cover it. One that is merely
 * absent from `compressed` stays: a read can leave out stored messages for other
 * reasons, and then nothing would be left of it.
 *
 * @param current - The run's in-memory list from before the compression.
 * @param compressed - The list after compression: summaries plus the rows left out of them.
 * @param own - What this compression summarized: its group, and the messages and
 *   earlier summaries that went into it.
 */
export const applyCompressionToMessages = (
  current: AgentState['messages'],
  compressed: AgentState['messages'],
  own: { messageGroupId: string; messageIds: string[]; sourceGroupIds?: string[] },
): AgentState['messages'] => {
  const currentIds = new Set(current.map((message) => message.id));
  const remainingIds = new Set(compressed.map((message) => message.id));

  const covered = new Set<RuntimeMessage>();
  const summariesAt = new Map<number, RuntimeMessage[]>();

  for (const summary of compressed) {
    if (summary.role !== 'compressedGroup' || currentIds.has(summary.id)) continue;

    // Another run of the conversation may have compressed shared history meanwhile;
    // its summary then stands in for that history here too.
    const isOwn = summary.id === own.messageGroupId;
    const memberIds = new Set<string>([
      ...summaryMemberIds(summary),
      ...(isOwn ? [...own.messageIds, ...(own.sourceGroupIds ?? [])] : []),
    ]);
    const isCovered = (message: RuntimeMessage) =>
      !isNonPersistedMessage(message) &&
      !remainingIds.has(message.id) &&
      (memberIds.has(message.id) ||
        // Members are folded for display: a tool result sits inside its answer.
        (message.role === 'tool' && memberIds.has(message.parentId)) ||
        // An earlier summary is replaced together with the messages it covers.
        (message.role === 'compressedGroup' &&
          summaryMemberIds(message).some((id) => memberIds.has(id))));

    const index = current.findIndex(isCovered);
    if (index === -1 && !isOwn) continue;
    for (const message of current) if (isCovered(message)) covered.add(message);

    const position = Math.max(0, index);
    summariesAt.set(position, [...(summariesAt.get(position) ?? []), summary]);
  }

  return current.flatMap((message, index) => [
    ...(summariesAt.get(index) ?? []),
    ...(covered.has(message) ? [] : [message]),
  ]);
};
