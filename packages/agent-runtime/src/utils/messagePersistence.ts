import type { AgentState } from '../types';
import { findRunRowIds, type RunIdentity } from './runRows';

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
 * - follow-ups that joined the run since it started are added.
 *
 * Everything else stays as it is: the prompt and its position, the history the
 * run started from, and the run's own answers exactly as the model wrote them
 * (tool names, thought signatures). Other runs' answers in the same conversation,
 * such as members replying in parallel, are left out, and so are the user messages
 * that opened them: `rows` is the whole conversation, where anyone may have written
 * while this run was waiting.
 *
 * @param current - The run's in-memory list; must satisfy {@link hasNonPersistedMessage}.
 * @param rows - Stored rows of the conversation, oldest first, not folded for display.
 * @param run - The run the list belongs to; see {@link findRunRowIds}.
 */
export const mergePersistedMessages = (
  current: AgentState['messages'],
  rows: AgentState['messages'],
  run: RunIdentity,
): AgentState['messages'] => {
  const merged: RuntimeMessage[] = [...current];
  const promptIndex = merged.findLastIndex(
    (message) => isNonPersistedMessage(message) && message.role === 'user',
  );
  const ownMessages = current.slice(promptIndex + 1);
  const ownIds = new Set(ownMessages.map((message) => message.id));
  // A call id comes from the provider and can repeat in another run, so a result
  // belongs to the run only together with the answer that made the call.
  const ownCallIds = new Map<string, Set<string>>(
    ownMessages
      .filter((message) => message.role === 'assistant')
      .map((message) => [
        message.id,
        new Set([...(message.tools ?? []), ...(message.tool_calls ?? [])].map((call) => call.id)),
      ]),
  );
  // Rows up to here predate the run; those it does not hold were left out on purpose.
  // Compressed history is still found, by its summary. Without any history the run
  // started on an empty conversation, so every row is newer than its prompt.
  const historyIds = new Set(current.slice(0, promptIndex + 1).map((message) => message.id));
  const rowsSinceStart = rows.slice(rows.findLastIndex((row) => historyIds.has(row.id)) + 1);

  const runRowIds = new Set(findRunRowIds(rows, run));

  // Position of the newest of the run's messages seen so far; a new row goes after it.
  let cursor = promptIndex;
  for (const row of rowsSinceStart) {
    if (ownIds.has(row.id)) {
      const index = merged.findIndex((message) => message.id === row.id);
      if (row.role === 'tool') merged[index] = row;
      cursor = Math.max(cursor, index);
    } else if (
      (row.role === 'user' && runRowIds.has(row.id)) ||
      (row.role === 'tool' && ownCallIds.get(row.parentId)?.has(row.tool_call_id))
    ) {
      merged.splice(++cursor, 0, row);
    }
  }

  return merged;
};

/**
 * Apply a finished compression to the in-memory list of a run that holds a
 * non-persisted message: each new summary takes the place of the messages it
 * covers, and everything else, the prompt included, stays where and as it was.
 *
 * A message is only removed when it is known to be in a summary. One that is merely
 * absent from `compressed` stays: a read can leave out stored messages for other
 * reasons, and then nothing would be left of it.
 *
 * Another run of the conversation may have compressed shared history meanwhile. Its
 * summary then stands in for that history here too. A summary of that run's own steps
 * does not: the list may hold the first of them, the empty answer a member replying in
 * parallel started with, but the work in it was never part of this run.
 *
 * @param current - The run's in-memory list from before the compression.
 * @param compressed - The list after compression: summaries plus the rows left out of them.
 * @param own - The summary this compression wrote, with the messages and earlier
 *   summaries that went into it.
 * @param storedGroupIds - Message id to the id of the summary that covers it, as
 *   stored. The nodes in `compressed` are folded for display and do not list every member.
 */
export const applyCompressionToMessages = (
  current: AgentState['messages'],
  compressed: AgentState['messages'],
  own: { messageGroupId: string; messageIds: string[]; sourceGroupIds?: string[] },
  storedGroupIds: ReadonlyMap<string, string> = new Map(),
): AgentState['messages'] => {
  const currentIds = new Set(current.map((message) => message.id));
  const remainingIds = new Set(compressed.map((message) => message.id));
  const summaries = compressed.filter(
    (message) => message.role === 'compressedGroup' && !currentIds.has(message.id),
  );
  const summaryIds = new Set(summaries.map((summary) => summary.id));
  const summarizedIds = new Set([...own.messageIds, ...(own.sourceGroupIds ?? [])]);
  // The members of an earlier summary move to the one that replaces it.
  const storedSummaryIdOf = (message: RuntimeMessage): string | undefined =>
    storedGroupIds.get(message.role === 'compressedGroup' ? message.lastMessageId : message.id);

  // Shared history always has a user message, or the summary that replaced it.
  const sharedSummaryIds = new Set(
    current
      .filter(({ id, role }) => id && (role === 'user' || role === 'compressedGroup'))
      .map((message) => storedSummaryIdOf(message)),
  );

  const summaryIdOf = (message: RuntimeMessage): string | undefined => {
    if (isNonPersistedMessage(message) || remainingIds.has(message.id)) return;
    const storedId = storedSummaryIdOf(message);
    const id = summarizedIds.has(message.id)
      ? own.messageGroupId
      : storedId === own.messageGroupId || sharedSummaryIds.has(storedId)
        ? storedId
        : undefined;
    return id && summaryIds.has(id) ? id : undefined;
  };

  const placed = new Set<string>();
  const result = current.flatMap((message) => {
    const summaryId = summaryIdOf(message);
    if (!summaryId) return [message];
    if (placed.has(summaryId)) return [];
    placed.add(summaryId);
    return summaries.filter((summary) => summary.id === summaryId);
  });

  // Never drop the summary just written, whatever it covers.
  return summaryIds.has(own.messageGroupId) && !placed.has(own.messageGroupId)
    ? [...summaries.filter((summary) => summary.id === own.messageGroupId), ...result]
    : result;
};
