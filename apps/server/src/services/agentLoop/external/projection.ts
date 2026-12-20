import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { and, eq, inArray, like, or } from 'drizzle-orm';

import { MessageModel } from '@/database/models/message';
import { ThreadModel } from '@/database/models/thread';
import { TopicModel } from '@/database/models/topic';
import {
  agentLoopExternalEvents as journal,
  agentLoopExternalSessions as sessions,
  agentLoopHistory as history,
  messages,
} from '@/database/schemas';

import {
  HeterogeneousPersistenceHandler,
  type HeterogeneousPersistenceHandlerDeps,
} from '../../heterogeneousAgent/HeterogeneousPersistenceHandler';
import { fenced, invalid, type LockedTurn, reused } from '../state';
import { restoreExternalSubagents } from './subagents';
import type { ExternalHead } from './terminal';
import { collectExternalUsage, enqueueExternalUsage, type UsageDelivery } from './usage';
import { type PreparedEvent, scrubText } from './wire';

type Cursor = { sourceSeq: number; resyncSnapshots?: string[]; retryFrom?: number };
const toolPrefix = 'external-tool:';

/** Only restore IDs named by the batch or belonging to the active assistant,
 * never scan another run's tools by topic or accept producer-supplied row IDs. */
async function loadTools(turn: LockedTurn, head: ExternalHead, items: PreparedEvent[]) {
  const { db, row } = turn;
  const wanted = new Set<string>();
  for (const {
    event: { data },
  } of items) {
    for (const id of [data.toolCallId, data.parentToolCallId, data.sourceToolCallId])
      if (typeof id === 'string') wanted.add(toolPrefix + id);
    if (Array.isArray(data.toolsCalling)) {
      if (data.toolsCalling.length > 512) invalid();
      for (const tool of data.toolsCalling) {
        if (!tool?.id || typeof tool.id !== 'string' || tool.id.length > 512) invalid();
        wanted.add(toolPrefix + tool.id);
      }
    }
  }
  if (wanted.size > 1024) invalid();
  const pointers = await db
    .select({ logicalId: history.logicalId, messageId: history.messageId })
    .from(history)
    .innerJoin(messages, eq(messages.id, history.messageId))
    .where(
      and(
        eq(history.turnId, row.id),
        like(history.logicalId, toolPrefix + '%'),
        eq(messages.topicId, row.topicId!),
        eq(messages.role, 'tool'),
        or(eq(messages.parentId, head.assistantId), inArray(history.logicalId, [...wanted])),
      ),
    );
  return new Map(pointers.map((p) => [p.logicalId.slice(toolPrefix.length), p.messageId]));
}

async function checkReplay({ db, row }: LockedTurn, head: ExternalHead, items: PreparedEvent[]) {
  const prior = items.filter((e) => e.sourceSeq <= head.committedSeq);
  const duplicates = await db
    .select({ seq: journal.sourceSeq, key: journal.eventKey, digest: journal.digest })
    .from(journal)
    .where(
      and(
        eq(journal.turnId, row.id),
        or(
          inArray(
            journal.sourceSeq,
            prior.map((e) => e.sourceSeq),
          ),
          inArray(
            journal.eventKey,
            items.map((e) => e.eventKey),
          ),
        ),
      ),
    );
  if (
    duplicates.length !== prior.length ||
    prior.some(
      (e) =>
        !duplicates.some(
          (d) => d.seq === e.sourceSeq && d.key === e.eventKey && d.digest === e.digest,
        ),
    )
  )
    reused();
  const fresh = items.slice(prior.length);
  if (new Set(fresh.map((e) => e.eventKey)).size !== fresh.length) reused();
  return fresh;
}

/** Each bounded slice commits the user-facing rows, index and ACK together.
 * A fresh reducer per transaction makes retry after rollback or replica loss
 * equivalent to a cold start at exactly the persisted cursor. */
export async function projectExternal(
  turn: LockedTurn,
  head: ExternalHead,
  events: PreparedEvent[],
  deliveries: UsageDelivery[],
): Promise<Cursor> {
  const { db, row, state } = turn;
  if (!row.topicId) fenced();
  const fresh = await checkReplay(turn, head, events);
  const sourceSeq = head.committedSeq;
  if (!fresh.length) return { sourceSeq };
  if (head.finishReason || state.phase === 'committed' || state.stopRequested) fenced();
  if (fresh[0].sourceSeq !== sourceSeq + 1) return { sourceSeq, retryFrom: sourceSeq + 1 };
  const usage = collectExternalUsage();
  const delegated: NonNullable<HeterogeneousPersistenceHandlerDeps['delegated']> = {
    recordUsage: usage.collect,
    restoreSubagents: (parents) => restoreExternalSubagents(turn, parents),
    assistantId: head.assistantId,
    lastStepIndex: head.lastStepIndex,
    createdAssistants: new Set(sourceSeq ? [] : [state.assistantMessageId]),
    scrubText,
    states: new Map(),
    tailId: head.tailId,
    toolIndex: await loadTools(turn, head, fresh),
  };
  const workspaceId = row.workspaceId ?? undefined;
  const handler = new HeterogeneousPersistenceHandler({
    userId: row.userId,
    workspaceId,
    delegated,
    messageModel: new MessageModel(db, row.userId, workspaceId),
    threadModel: new ThreadModel(db, row.userId, workspaceId),
    topicModel: new TopicModel(db, row.userId, workspaceId),
  });
  const outcome = await handler.ingest({
    operationId: row.id,
    topicId: row.topicId,
    assistantMessageId: state.assistantMessageId,
    events: fresh.map(({ event }) => event as AgentStreamEvent),
  });
  if (outcome.resyncSnapshots.length)
    return { sourceSeq, resyncSnapshots: outcome.resyncSnapshots };
  const projected = delegated.states.get(row.id);
  if (!projected) fenced();
  const runNo = projected.lastStepIndex + 1;
  const mappings = [...delegated.createdAssistants].map((messageId) => ({
    messageId,
    logicalId: 'external-assistant:' + messageId,
    turnId: row.id,
    runNo,
  }));
  for (const [id, messageId] of projected.toolMsgIdByCallId) {
    if (delegated.toolIndex.get(id) === messageId) continue;
    if (!id || id.length > 512 || delegated.toolIndex.has(id)) reused();
    mappings.push({ turnId: row.id, messageId, logicalId: toolPrefix + id, runNo });
  }
  if (mappings.length) await db.insert(history).values(mappings);
  const committedSeq = fresh.at(-1)!.sourceSeq;
  await db.insert(journal).values(
    fresh.map(({ sourceSeq, eventKey, digest, event }) => ({
      turnId: row.id,
      sourceSeq,
      eventKey,
      digest,
      eventType: event.type,
    })),
  );
  await db
    .update(sessions)
    .set({
      committedSeq,
      updatedAt: new Date(),
      lastStepIndex: projected.lastStepIndex,
      assistantId: projected.main.currentAssistantId,
      tailId: projected.main.lastSpineMessageId,
    })
    .where(eq(sessions.turnId, row.id));
  deliveries.push(...(await enqueueExternalUsage(turn, usage.pending, committedSeq)));
  return { sourceSeq: committedSeq };
}
