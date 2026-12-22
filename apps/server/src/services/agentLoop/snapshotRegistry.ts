import type { LoopHandoff } from '@lobechat/types';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { agentLoopOutbox as jobs } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { FileS3 } from '@/server/modules/S3';

import { fenced, sha256 } from './state';

export type Snapshot = Extract<LoopHandoff, { kind: 'snapshot' }>;
export const activeSnapshots = (turnId: string, deploymentId: string) =>
  and(
    eq(jobs.turnId, turnId),
    eq(jobs.deploymentId, deploymentId),
    eq(jobs.kind, 'snapshot'),
    isNull(jobs.ackAt),
  );
export const ready = sql<boolean>`(${jobs.handoff}->>'ready')::boolean`;
export const revision = sql<number>`(${jobs.handoff}->>'revision')::bigint`;

export function snapshotKey(deploymentId: string, turnId: string, info: Snapshot) {
  const { partition, epoch, claim, revision, digest } = info;
  if (
    ![partition, claim, digest].every((item) => /^[a-f0-9]{64}$/.test(item)) ||
    ![epoch, revision].every((n) => Number.isSafeInteger(n) && n > 0)
  )
    fenced();
  return [
    'agent-recovery/v1',
    sha256(deploymentId),
    partition,
    sha256(turnId),
    epoch,
    claim,
    revision + '-' + digest + '.bin',
  ].join('/');
}

/** Revoke the read first. No object call under an operation lock.
 * An interrupted put keeps a separate deletion ticket and grace period. */
export function retireSnapshots(
  db: LobeChatDatabase,
  turnId: string,
  deploymentId: string,
  before?: { generation: number; revision: number },
) {
  return db
    .update(jobs)
    .set({
      handoff: sql`${jobs.handoff} || '{"ready":false}'::jsonb`,
      nextAt: sql`case when ${ready} then now() else ${jobs.nextAt} end`,
    })
    .where(
      and(
        activeSnapshots(turnId, deploymentId),
        before
          ? sql`(${jobs.generation},${revision}) < (${before.generation}::int,${before.revision}::bigint)`
          : undefined,
      ),
    );
}

export async function deleteSnapshot(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  id: string,
  turnId: string,
  info: Snapshot,
  objects: Pick<FileS3, 'deleteFile'> = new FileS3(),
) {
  const key = snapshotKey(deployment.LOOP_DEPLOYMENT_ID, turnId, info);
  // Atomically win against a late put that tries to publish this revision.
  const condition = and(
    activeSnapshots(turnId, deployment.LOOP_DEPLOYMENT_ID),
    eq(jobs.id, id),
    sql`${jobs.handoff}->>'digest'=${info.digest}`,
  );
  const [owned] = await db
    .update(jobs)
    .set({ handoff: { ...info, ready: false } })
    .where(
      and(
        condition,
        sql`(not ${ready} or (${jobs.handoff}->>'expiresAt')::bigint<=extract(epoch from clock_timestamp())*1000)`,
      ),
    )
    .returning({ id: jobs.id });
  if (!owned) return;
  await objects.deleteFile(key, { abortSignal: AbortSignal.timeout(10000) });
  await db
    .update(jobs)
    .set({ ackAt: sql`now()`, handoff: null })
    .where(condition);
}
