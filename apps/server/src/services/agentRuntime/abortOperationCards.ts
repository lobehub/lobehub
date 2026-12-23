import { and, eq, ne, sql } from 'drizzle-orm';

import { AgentInterventionModel } from '@/database/models/agentIntervention';
import { HumanApprovalAlreadyResolvedError, MessageModel } from '@/database/models/message';
import { agentInterventions, messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

/** What the model reads on the next turn in place of the unanswered card's result. */
export const ENDED_RUN_TOOL_CONTENT =
  'The run stopped before an answer was received, so this request was withdrawn.';

export interface AbortOperationCardsParams {
  operationId: string;
  topicId: string;
  userId: string;
  workspaceId?: string;
}

/**
 * Withdraw every card a run left `pending` once the run itself is over.
 *
 * A pending card is a promise that someone is waiting for the answer. After an
 * abandonment (the gateway watchdog, a dead device process) nobody is: the
 * answer has no run to reach, so every Allow / Deny fails, and the card keeps
 * the chat input hidden, so the user cannot even send a new message. Marking
 * the cards `aborted` (and their Cloud v2 batches `session_ended`) is the same
 * outcome Stop produces and what the clients render as "the run ended".
 *
 * Returns how many cards were withdrawn. A card the user answered in the
 * meantime is left as answered.
 */
export const abortOperationCards = async (
  db: LobeChatDatabase,
  { operationId, topicId, userId, workspaceId }: AbortOperationCardsParams,
): Promise<number> => {
  // `messages_topic_id_idx` bounds the scan to this topic's rows.
  const pending = await db
    .select({ id: messagePlugins.id })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.userId, userId),
        eq(messages.role, 'tool'),
        sql`${messagePlugins.intervention}->>'operationId' = ${operationId}`,
        sql`${messagePlugins.intervention}->>'status' = 'pending'`,
      ),
    );

  let withdrawn = 0;
  if (pending.length > 0) {
    try {
      // The run may belong to a shared-agent visitor conversation, whose rows the
      // default gate hides; the ids come from the run's own durable row.
      await new MessageModel(db, userId, workspaceId, undefined, {
        includeShareVisitor: true,
      }).resolveHumanApproval(
        pending.map(({ id }) => ({
          content: ENDED_RUN_TOOL_CONTENT,
          id,
          intervention: { rejectedReason: 'session_ended', status: 'aborted' as const },
        })),
        { publishResult: true },
      );
      withdrawn = pending.length;
    } catch (error) {
      // An answer that landed first wins; it has nowhere to go either, but it
      // is the user's own decision and stays on the card.
      if (!(error instanceof HumanApprovalAlreadyResolvedError)) throw error;
    }
  }

  await closeOperationReviews(db, { operationId, userId, workspaceId });

  return withdrawn;
};

/** End the review records a run left open. Its cards are not touched. */
export const closeOperationReviews = async (
  db: LobeChatDatabase,
  { operationId, userId, workspaceId }: Omit<AbortOperationCardsParams, 'topicId'>,
): Promise<void> => {
  const openBatches = await db
    .selectDistinct({ batchId: agentInterventions.batchId })
    .from(agentInterventions)
    .where(
      and(
        eq(agentInterventions.operationId, operationId),
        eq(agentInterventions.status, 'pending'),
        ne(agentInterventions.source, 'go-v1'),
      ),
    );
  if (openBatches.length > 0) {
    const model = new AgentInterventionModel(db, userId, workspaceId);
    for (const { batchId } of openBatches) {
      await model.markBatchTerminal(operationId, batchId, 'session_ended');
    }
  }
};
