import { and, eq } from 'drizzle-orm';

import {
  agentLoopTraceArchives as archives,
  agentLoopTraceVersions as versions,
  agentOperations,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { loopState } from '../state';

export const retentionDays = () => {
  const days = Number(process.env.LOOP_TRACE_RETENTION_DAYS);
  return Number.isSafeInteger(days) && days > 0 && days <= 3650 ? days : 30;
};

// Delayed ingestion is distinct from a lost batch. A late seal or the
// remaining steps can still produce a new version until retention ends.
export const checkAfter = (completedAt: Date) => new Date(completedAt.getTime() + 120_000);
export const missingSteps = 'accepted trace steps missing after grace period';
const missingSeal = 'trace seal missing after grace period';

// The existing settlement event is durable even when no producer ever
// reached the archive. Use its operation id, never a scan of operations.
// Both this callback and indexed maintenance are safe to retry.
export async function scheduleArchiveCheck(
  db: LobeChatDatabase,
  deploymentId: string,
  operationId: string,
) {
  await db.transaction(async (tx) => {
    const [op] = await tx
      .select({
        completedAt: agentOperations.completedAt,
        createdAt: agentOperations.createdAt,
        metadata: agentOperations.metadata,
        traceS3Key: agentOperations.traceS3Key,
      })
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId))
      .for('share');
    if (!op?.completedAt) return;
    const state = loopState(op, deploymentId);
    if (state?.tracePolicy !== 'full' || state.phase !== 'committed') return;
    const now = new Date();
    const expiresAt = new Date(op.createdAt.getTime() + retentionDays() * 86_400_000);
    if (expiresAt <= now) return;
    const due = checkAfter(op.completedAt);
    const scope = and(
      eq(archives.operationId, operationId),
      eq(archives.deploymentId, deploymentId),
    );
    const [created] = await tx
      .insert(archives)
      .values({
        deploymentId,
        epoch: state.epoch,
        expiresAt,
        operationId,
        retryAt: due,
        revision: 1,
        state: 'recording',
      })
      .onConflictDoNothing()
      .returning({ revision: archives.revision });
    if (created) {
      await tx
        .insert(versions)
        .values({ operationId, coveredSeq: 0, revision: 1, state: 'recording' });
      if (due > now) return;
    }
    const [archive] = await tx.select().from(archives).where(scope).for('update');
    if (
      !archive ||
      archive.expiresAt <= now ||
      archive.state === 'expired' ||
      archive.state === 'incomplete'
    )
      return;
    const matches = archive.expectedSeq === state.traceSeq;
    if (matches && archive.state === 'ready') {
      // A seal can arrive before Commit. It must still trigger the final
      // compatibility export even if the producer sends nothing else.
      if (
        archive.coveredSeq > 0 &&
        !archive.retryAt &&
        (!archive.exportKey || op.traceS3Key !== archive.exportKey)
      )
        await tx.update(archives).set({ retryAt: now, updatedAt: now }).where(scope);
      return;
    }
    const staleSeal = archive.expectedSeq !== null && !matches;
    if (!staleSeal && due > now) {
      if (!archive.retryAt || archive.retryAt.getTime() !== due.getTime())
        await tx.update(archives).set({ retryAt: due }).where(scope);
      return;
    }
    const revision = archive.revision + 1;
    const missingReason = staleSeal
      ? 'trace seal does not match committed range'
      : archive.cause
        ? missingSteps
        : missingSeal;
    await tx
      .update(archives)
      .set({
        cause: staleSeal ? null : archive.cause,
        expectedSeq: state.traceSeq,
        missingReason,
        retryAt: null,
        revision,
        state: 'incomplete',
        updatedAt: now,
      })
      .where(scope);
    await tx.insert(versions).values({
      operationId,
      coveredSeq: archive.coveredSeq,
      revision,
      state: 'incomplete',
    });
  });
}
