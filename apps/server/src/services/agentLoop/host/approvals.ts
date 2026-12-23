import type { AgentState } from '@lobechat/agent-runtime';
import type { ChatToolPayload } from '@lobechat/types';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { MessageModel } from '@/database/models/message';
import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { ApprovalRequested } from '@/server/modules/AgentLoop/proto/host_pb';
import type { TurnScope } from '@/server/modules/AgentLoop/proto/input_pb';
import { closeOperationReviews } from '@/server/services/agentRuntime/abortOperationCards';
import { notifyPendingAgentIntervention } from '@/server/services/agentRuntime/CompletionLifecycle/intervention';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';

import type { HostOperation } from './operation';
import { includesVisitor, operationState } from './turnState';

/** The held calls in the order the model made them, as the previous engine parks them. */
async function readHeld(
  db: LobeChatDatabase,
  { id, topicId }: HostOperation,
  { assistantMessageId, toolMessageIds }: ApprovalRequested,
) {
  if (!topicId || !toolMessageIds.length) return;
  const rows = await db
    .select({
      apiName: messagePlugins.apiName,
      arguments: messagePlugins.arguments,
      id: messages.id,
      identifier: messagePlugins.identifier,
      intervention: messagePlugins.intervention,
      toolCallId: messagePlugins.toolCallId,
      type: messagePlugins.type,
    })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.parentId, assistantMessageId),
        inArray(messages.id, toolMessageIds),
        sql`${messagePlugins.intervention}->>'operationId'=${id}`,
        sql`${messagePlugins.intervention}->>'status'='pending'`,
      ),
    )
    .orderBy(asc(sql`(${messagePlugins.intervention}->>'itemIndex')::int`));
  const batch = rows[0]?.intervention;
  // Records exist for a complete batch only. One that is decided or withdrawn
  // by now has nobody left to ask.
  if (rows.length !== toolMessageIds.length || !batch?.batchId) return;
  return { batch, rows };
}

/** Records the held calls for review, and tells whoever may decide. */
export async function requestReviews(
  db: LobeChatDatabase,
  operation: HostOperation,
  scope: TurnScope,
  event: ApprovalRequested,
) {
  const held = await readHeld(db, operation, event);
  if (!held || operation.status !== 'waiting_for_human') return;
  const { batch, rows } = held;
  const { approval, assistantMessageId, unknownApi } = event;
  const state = {
    ...operationState(operation, scope),
    operationToolSet: {
      manifestMap: Object.fromEntries(
        rows.map(({ identifier }) => [
          identifier,
          {
            api: unknownApi
              ? []
              : rows
                  .filter((row) => row.identifier === identifier)
                  .map(({ apiName }) => ({ name: apiName })),
          },
        ]),
      ),
    },
    pendingApprovalBatch: {
      assistantMessageId,
      id: batch.batchId,
      sealed: true,
      stepIndex: batch.stepIndex,
    },
    pendingToolMessageIds: Object.fromEntries(rows.map((row) => [row.toolCallId, row.id])),
    pendingToolsCalling: rows.map(
      (row) =>
        ({
          apiName: row.apiName,
          arguments: row.arguments ?? '',
          id: row.toolCallId,
          identifier: row.identifier,
          type: row.type,
        }) as ChatToolPayload,
    ),
    securityBlacklist: approval?.blacklistJson ? JSON.parse(approval.blacklistJson) : undefined,
    status: 'waiting_for_human',
    userInterventionConfig: approval && {
      allowList: approval.allowList,
      approvalMode: approval.mode,
    },
  } as unknown as AgentState;
  const workspaceId = operation.workspaceId ?? undefined;
  await notifyPendingAgentIntervention(
    {
      messageModel: new MessageModel(db, operation.userId, workspaceId, undefined, {
        includeShareVisitor: includesVisitor(operation, scope),
      }),
      serverDB: db,
      userId: operation.userId,
      workspaceId,
    } as Parameters<typeof notifyPendingAgentIntervention>[0],
    operation.id,
    state,
  );
}

/** The `beforeHumanIntervention` hook. Nothing waits for it, as before. */
export async function announceHeldCalls(
  db: LobeChatDatabase,
  operation: HostOperation,
  event: ApprovalRequested,
) {
  const held = await readHeld(db, operation, event);
  if (!held) return;
  await hookDispatcher
    .dispatch(
      operation.id,
      'beforeHumanIntervention',
      {
        operationId: operation.id,
        pendingTools: held.rows.map(({ apiName, identifier }) => ({ apiName, identifier })),
        stepIndex: held.batch.stepIndex,
        userId: operation.userId,
      } as never,
      operationState(operation).host?.hooks,
    )
    .catch(() => {});
}

/** Ends the records a finished turn left open. Go has settled the cards. */
export const closeReviews = (db: LobeChatDatabase, { id, userId, workspaceId }: HostOperation) =>
  closeOperationReviews(db, { operationId: id, userId, workspaceId: workspaceId ?? undefined });
