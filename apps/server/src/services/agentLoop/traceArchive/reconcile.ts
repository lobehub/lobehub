import { and, eq } from 'drizzle-orm';

import {
  agentLoopTraceArchives as archives,
  agentLoopTraceVersions as versions,
  agentOperations,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { loopState } from '../state';
import { checkAfter, missingSteps, publishRevision, retentionDays } from './revision';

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
        sourceDeletedAt: agentOperations.sourceDeletedAt,
        createdAt: agentOperations.createdAt,
        metadata: agentOperations.metadata,
        traceS3Key: agentOperations.traceS3Key,
      })
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId))
      .for('share');
    if (!op?.completedAt) return;
    const state = loopState(op, deploymentId);
    if (op.sourceDeletedAt || state?.accessRevoked) {
      await tx
        .update(archives)
        .set({ expiresAt: new Date() })
        .where(and(eq(archives.operationId, operationId), eq(archives.deploymentId, deploymentId)));
      return;
    }
    if (state?.tracePolicy !== 'full' || state.phase !== 'committed') return;
    const now = new Date();
    const expiresAt = new Date(op.createdAt.getTime() + retentionDays() * 86_400_000);
    if (expiresAt <= now) return;
    const due = checkAfter(op.completedAt);
    const scope = and(
      eq(archives.operationId, operationId),
      eq(archives.deploymentId, deploymentId),
    );
    const seal = state.traceSeq > 0 ? state.traceSealStatus : undefined;
    const initial = seal ? 'pending' : 'recording';
    const [created] = await tx
      .insert(archives)
      .values({
        cause: seal,
        deploymentId,
        epoch: state.epoch,
        expectedSeq: seal ? state.traceSeq : null,
        expiresAt,
        operationId,
        retryAt: due,
        revision: 1,
        state: initial,
      })
      .onConflictDoNothing()
      .returning({ revision: archives.revision });
    if (created) {
      await tx.insert(versions).values({ operationId, coveredSeq: 0, revision: 1, state: initial });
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
    // Commit can win or lose the race with Append and Seal. Never replace
    // an explicit producer loss, a mismatched range or a newer owner's seal.
    if (
      seal &&
      !archive.cause &&
      archive.expectedSeq === null &&
      archive.epoch <= state.epoch &&
      archive.receivedSeq <= state.traceSeq
    ) {
      await publishRevision(
        tx as unknown as LobeChatDatabase,
        {
          ...archive,
          cause: seal,
          epoch: state.epoch,
          expectedSeq: state.traceSeq,
          missingReason: due <= now && archive.coveredSeq !== state.traceSeq ? missingSteps : null,
        },
        op.completedAt,
      );
      return;
    }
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
