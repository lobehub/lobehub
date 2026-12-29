import { devicePoolKey } from '@lobechat/types';
import { and, count, eq, gt, ne, or, sql } from 'drizzle-orm';

import { agentOperations } from '../schemas/agentOperations';
import type { LobeChatDatabase } from '../type';

/** A row still `running` after this long lost its process; it no longer occupies a machine. */
const MAX_RUN_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * The machine a run's commands execute on: its Hand when the agent process was
 * split from it, else the device the process itself was dispatched to. Empty for
 * a run on no device: a jsonb value is compared with '' and never tested for
 * null, which can crash the production planner (see `jsonbNullTest.test.ts`).
 */
const executingDevice = sql<string>`coalesce(${agentOperations.metadata} -> 'heteroHand' ->> 'deviceId', ${agentOperations.metadata} -> 'heteroDeviceRoute' ->> 'deviceId', '')`;
/** The workspace pool that same device is connected in; empty for a personal device. */
const executingPool = sql<string>`coalesce(case when coalesce(${agentOperations.metadata} -> 'heteroHand' ->> 'deviceId', '') <> '' then ${agentOperations.metadata} -> 'heteroHand' ->> 'deviceWorkspaceId' else ${agentOperations.metadata} -> 'heteroDeviceRoute' ->> 'deviceWorkspaceId' end, '')`;

/**
 * How many agent runs execute on each device now, by `devicePoolKey`.
 *
 * Covers everyone's runs in the workspace (a shared machine is as busy as all
 * of them make it) and the caller's own runs anywhere, which is all a personal
 * device can carry. Only counts leave here, so a private conversation is never
 * named. `exceptOperationId` leaves out the run that asks about the others.
 */
export const countRunningByDevice = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  { exceptOperationId, now = new Date() }: { exceptOperationId?: string; now?: Date } = {},
): Promise<Map<string, number>> => {
  const rows = await db
    .select({ deviceId: executingDevice, runs: count(), workspaceId: executingPool })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.status, 'running'),
        gt(agentOperations.createdAt, new Date(now.getTime() - MAX_RUN_AGE_MS)),
        scope.workspaceId
          ? or(
              eq(agentOperations.workspaceId, scope.workspaceId),
              eq(agentOperations.userId, scope.userId),
            )
          : eq(agentOperations.userId, scope.userId),
        sql`${executingDevice} <> ''`,
        exceptOperationId ? ne(agentOperations.id, exceptOperationId) : undefined,
      ),
    )
    .groupBy(executingDevice, executingPool);
  return new Map(rows.map(({ runs, ...device }) => [devicePoolKey(device), runs]));
};
