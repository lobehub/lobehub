import { and, count, eq, gt, lt, or, sql } from 'drizzle-orm';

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
/** The pool that same device is connected in; null for a personal device. */
const executingDevicePool = sql<
  string | null
>`case when coalesce(${agentOperations.metadata} -> 'heteroHand' ->> 'deviceId', '') <> '' then ${agentOperations.metadata} -> 'heteroHand' ->> 'deviceWorkspaceId' else ${agentOperations.metadata} -> 'heteroDeviceRoute' ->> 'deviceWorkspaceId' end`;

export interface DeviceRuns {
  runs: number;
  /** The workspace pool the device is connected in; absent for a personal device. */
  workspaceId?: string;
}

/**
 * How many agent runs execute on each device now, by gateway device id.
 *
 * Covers everyone's runs in the workspace (a shared machine is as busy as all
 * of them make it) and the caller's own runs anywhere, which is all a personal
 * device can carry. Only counts leave here, so a private conversation is never
 * named. `startedBefore` leaves out that run and every later one, so runs that
 * start together are placed in order instead of all seeing the same free machine.
 */
export const countRunningByDevice = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  { now = new Date(), startedBefore }: { now?: Date; startedBefore?: string } = {},
): Promise<Map<string, DeviceRuns>> => {
  const rows = await db
    .select({
      deviceId: executingDevice,
      runs: count(),
      workspaceId: sql<string | null>`max(${executingDevicePool})`,
    })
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
        startedBefore
          ? lt(
              agentOperations.createdAt,
              sql`(select created_at from agent_operations where id = ${startedBefore})`,
            )
          : undefined,
      ),
    )
    .groupBy(executingDevice);
  return new Map(
    rows.map(({ deviceId, runs, workspaceId }) => [
      deviceId,
      { runs, ...(workspaceId ? { workspaceId } : {}) },
    ]),
  );
};
