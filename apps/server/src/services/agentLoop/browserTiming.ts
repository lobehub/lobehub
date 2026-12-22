import type { LoopBrowserTiming } from '@lobechat/types';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  liveOperationSource,
  loopAccessNotRevoked,
  withoutLoopShare,
} from '@/database/utils/operationSource';

import type { Scope } from './state';

/**
 * Keep the client observation outside loop ownership and billing state. Only
 * the submitting owner can annotate a settled operation in this deployment.
 * The conditional update is the idempotency gate across tabs and servers.
 * Self-assignment suppresses Drizzle's timestamp hooks on this diagnostic write.
 */
export async function recordBrowserTiming(
  db: LobeChatDatabase,
  deploymentId: string,
  caller: Scope,
  operationId: string,
  timing: LoopBrowserTiming,
) {
  const op = agentOperations;
  const [recorded] = await db
    .update(op)
    .set({
      accessedAt: sql`${op.accessedAt}`,
      metadata: sql`jsonb_set(${op.metadata}, '{loopBrowserTiming}', ${JSON.stringify(timing)}::jsonb)`,
      updatedAt: sql`${op.updatedAt}`,
    })
    .where(
      and(
        eq(op.id, operationId),
        eq(op.userId, caller.userId),
        caller.workspaceId ? eq(op.workspaceId, caller.workspaceId) : isNull(op.workspaceId),
        sql`${op.metadata}->'loop'->>'deploymentId' = ${deploymentId}`,
        sql`${op.metadata}->'loop'->>'phase' = 'committed'`,
        withoutLoopShare(),
        loopAccessNotRevoked(),
        liveOperationSource(),
        sql`not coalesce(jsonb_exists(${op.metadata}, 'loopBrowserTiming'), false)`,
      ),
    )
    .returning({ id: op.id });
  return !!recorded;
}
