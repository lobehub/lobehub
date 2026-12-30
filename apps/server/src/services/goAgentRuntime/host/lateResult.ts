import { create } from '@bufbuild/protobuf';
import { ABORTED_TOOL_CONTENT } from '@lobechat/agent-runtime';
import type { ExecuteToolRequest } from '@lobechat/proto/agent-runtime/host';
import {
  SignalRequestSchema,
  SignalStatus,
  type ToolResult,
} from '@lobechat/proto/agent-runtime/signal';
import { isRecord } from '@lobechat/utils/object';
import { and, eq, sql } from 'drizzle-orm';

import { agentOperations, messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { wait } from './execution';
import { type HostOperation, isEnded } from './operation';
import type { ToolReplyMetadata } from './reply';
import type { HostServices } from './toolHost';

const read = <T>(json: string): T | undefined => (json ? (JSON.parse(json) as T) : undefined);

/**
 * Hands a result back after its connection was lost. Repeats until Go has it,
 * or until the turn turns out to be over, when only the card is left to update.
 * The card of a turn that was stopped says so already, and keeps saying it.
 */
export async function returnResult(
  { db, signal }: Pick<HostServices, 'db' | 'signal'>,
  operation: HostOperation,
  request: ExecuteToolRequest,
  callId: string,
  result: ToolResult,
) {
  const message = create(SignalRequestSchema, {
    kind: { case: 'toolResult', value: result },
    sentAtMs: BigInt(Date.now()),
    signalId: `tool_result:${callId}`,
    turnId: operation.id,
  });
  for (let delayMs = 500; ; delayMs = Math.min(delayMs * 2, 30_000)) {
    try {
      const { currentJson, status } = await signal(message);
      switch (status) {
        case SignalStatus.ACCEPTED:
        case SignalStatus.CONFLICT:
        case SignalStatus.DUPLICATE: {
          return;
        }
        case SignalStatus.TURN_ENDED: {
          return (await statusOf(db, operation.id)) === 'interrupted'
            ? undefined
            : await updateCard(db, operation, request, result, currentJson);
        }
      }
    } catch (error) {
      turnLog.error('Cannot hand a tool result back yet', { error, operationId: operation.id });
      // Go may have dropped the turn already. The database then knows.
      const status = await statusOf(db, operation.id).catch(() => 'running' as const);
      if (status === 'interrupted') return;
      if (!status || isEnded({ status })) return updateCard(db, operation, request, result);
    }
    await wait(delayMs);
  }
}

async function statusOf(db: LobeChatDatabase, turnId: string) {
  const [row] = await db
    .select({ status: agentOperations.status })
    .from(agentOperations)
    .where(eq(agentOperations.id, turnId));
  return row?.status;
}

/**
 * Shows a late result on the card of the ended turn. What the user wrote or
 * cleared there since wins, and a deleted card stays deleted.
 */
export async function updateCard(
  db: LobeChatDatabase,
  operation: Pick<HostOperation, 'userId'>,
  { dispatchId, toolMessageId }: Pick<ExecuteToolRequest, 'dispatchId' | 'toolMessageId'>,
  result: ToolResult,
  /** What the turn left on the card, `{ content }`, if Go still knows. */
  currentJson = '',
) {
  if (result.content === ABORTED_TOOL_CONTENT) return;
  const extra = read<ToolReplyMetadata>(result.metadataJson) ?? {};
  const left = [ABORTED_TOOL_CONTENT, read<{ content?: string }>(currentJson)?.content];

  await db.transaction(async (tx) => {
    const [card] = await tx
      .select({ content: messages.content, metadata: messages.metadata })
      .from(messages)
      .where(
        and(
          eq(messages.id, toolMessageId),
          eq(messages.userId, operation.userId),
          eq(messages.role, 'tool'),
          sql`${messages.metadata}->'turnAction'->>'dispatchId' = ${dispatchId}`,
          notTrashed(messages.isDeleted),
        ),
      )
      .for('update');
    if (!card) return;
    const untouched = left.includes(card.content ?? undefined);
    await tx
      .update(messages)
      .set({
        ...(untouched && { content: result.content }),
        metadata: {
          ...(card.metadata as Record<string, unknown>),
          ...extra.metadata,
          toolExecutionTimeMs: extra.executionTime ?? 0,
          toolResultStop: result.stop,
          toolResultSuccess: result.success,
          ...(!!extra.workRegistration && { toolWorkRegistration: extra.workRegistration }),
        } as typeof card.metadata,
        updatedAt: new Date(),
      })
      .where(eq(messages.id, toolMessageId));
    const [plugin] = await tx
      .select({ intervention: messagePlugins.intervention })
      .from(messagePlugins)
      .where(eq(messagePlugins.id, toolMessageId));
    await tx
      .update(messagePlugins)
      .set({
        error: read(result.errorJson) ?? null,
        // It did finish after all.
        ...(isRecord(plugin?.intervention) &&
          plugin.intervention.status === 'aborted' && { intervention: { status: 'none' } }),
        state: read(result.stateJson) ?? null,
      })
      .where(eq(messagePlugins.id, toolMessageId));
  });
}
