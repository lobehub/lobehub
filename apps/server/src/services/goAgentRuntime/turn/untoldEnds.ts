import type { SerializedAgentHook } from '@lobechat/types';
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { agentOperations, messagePlugins } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { goOperation } from '@/database/utils/operationSource';
import { GroupMemberAnchorNotFoundError } from '@/server/services/agentRuntime/AgentRuntimeService/groupMember';
import { SubAgentBridgeUndeliverableError } from '@/server/services/agentRuntime/AgentRuntimeService/subAgentBridgeError';
import type {
  GroupActionMemberBridgeParams,
  SubAgentBridgeParams,
} from '@/server/services/agentRuntime/types';

/** The child tells its end itself, and its notice is tried again for a while. */
const tellAfterMs = 5 * 60_000;
const oldestMs = 7 * 24 * 60 * 60_000;
const limit = 50;

type Bridge = GroupActionMemberBridgeParams | SubAgentBridgeParams;
export interface UntoldEnd {
  bridge: Bridge;
  id: string;
  userId: string;
  workspaceId: string | null;
}

/** The row that waits for the child: the call's own, or that of one member. */
const rowOf = (bridge: Bridge) =>
  'toolMessageId' in bridge ? bridge.toolMessageId : bridge.anchorMessageId;

/**
 * Children that ended a while ago while a turn still waits for them. The engine
 * tells the end of its own children until it is heard. An external agent, or a
 * child on the previous engine, only sends a notice, which can get lost.
 */
export async function untoldEnds(db: LobeChatDatabase, deploymentId: string): Promise<UntoldEnd[]> {
  const child = alias(agentOperations, 'child');
  const parent = alias(agentOperations, 'parent');
  const before = (ms: number) => new Date(Date.now() - ms);
  const ended = await db
    .select({
      hooks: sql<SerializedAgentHook[] | null>`${child.metadata} -> '_hooks'`,
      id: child.id,
      reason: child.completionReason,
      status: child.status,
      userId: child.userId,
      workspaceId: child.workspaceId,
    })
    .from(parent)
    .innerJoin(child, eq(child.parentOperationId, parent.id))
    .where(
      and(
        eq(parent.status, 'waiting_for_async_tool'),
        gte(parent.createdAt, before(oldestMs)),
        goOperation(parent.id),
        sql`${parent.metadata} #>> '{turn,deploymentId}' = ${deploymentId}`,
        inArray(child.status, ['abandoned', 'done', 'error', 'interrupted']),
        lt(child.completedAt, before(tellAfterMs)),
        sql`not ${goOperation(child.id)}`,
      ),
    );
  const ends = ended.flatMap(({ hooks, id, reason, status, ...owner }) => {
    const body = hooks?.find((hook) =>
      ['group-member-bridge', 'sub-agent-bridge'].includes(hook.id),
    )?.webhook?.body;
    // The receiver knows no reason for a run that was given up.
    const why = status === 'abandoned' ? 'error' : (reason ?? status);
    const bridge = { ...body, operationId: id, reason: why } as Bridge;
    return body && rowOf(bridge) ? [{ ...owner, bridge, id }] : [];
  });
  if (ends.length === 0) return [];

  const waiting = await db
    .select({ id: messagePlugins.id })
    .from(messagePlugins)
    .where(
      and(
        inArray(
          messagePlugins.id,
          ends.map(({ bridge }) => rowOf(bridge)),
        ),
        sql`${messagePlugins.state} ->> 'status' = 'pending'`,
      ),
    );
  const rows = new Set(waiting.map(({ id }) => id));
  return ends.filter(({ bridge }) => rows.has(rowOf(bridge))).slice(0, limit);
}

/** Tells the end again, the way the notice does. Only the first one counts. */
export async function tellEnd(db: LobeChatDatabase, { bridge, userId, workspaceId }: UntoldEnd) {
  // Loaded late, because starting a run reaches most of the server.
  const { AiAgentService } = await import('../../aiAgent');
  const service = new AiAgentService(db, userId, { workspaceId: workspaceId ?? undefined });
  try {
    await ('toolMessageId' in bridge
      ? service.completeSubAgentBridge(bridge)
      : service.completeGroupActionMember(bridge));
  } catch (error) {
    // The conversation was deleted meanwhile.
    if (
      error instanceof SubAgentBridgeUndeliverableError ||
      error instanceof GroupMemberAnchorNotFoundError
    )
      return;
    throw error;
  }
}
