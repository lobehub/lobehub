import type { AgentTraceArchive } from '@lobechat/types';
import { eq } from 'drizzle-orm';

import {
  agentLoopTraceArchives as archives,
  agentLoopTraceVersions as versions,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { PoolIntegrityError } from './pool';
import { readPool } from './resolve';

export const retentionDays = () => {
  const days = Number(process.env.LOOP_TRACE_RETENTION_DAYS);
  return Number.isSafeInteger(days) && days > 0 && days <= 3650 ? days : 30;
};

// Delayed ingestion is distinct from a lost batch. A late seal or the
// remaining steps can still produce a new version until retention ends.
export const checkAfter = (completedAt: Date) => new Date(completedAt.getTime() + 120_000);
export const missingSteps = 'accepted trace steps missing after grace period';

// Both the producer RPC and its Commit-bound copy publish under the same
// row lock. A seal alone never proves contiguous coverage or valid references.
export async function publishRevision(
  tx: LobeChatDatabase,
  archive: AgentTraceArchive,
  completedAt: Date | null,
) {
  const { operationId, cause, epoch, coveredSeq, receivedSeq, expectedSeq } = archive;
  let { missingReason } = archive;
  if (!missingReason && expectedSeq === coveredSeq) {
    try {
      await readPool(tx, operationId, coveredSeq, true);
    } catch (error) {
      if (!(error instanceof PoolIntegrityError)) throw error;
      missingReason = 'incomplete context references';
    }
  }
  const status = missingReason
    ? 'incomplete'
    : expectedSeq === null
      ? 'recording'
      : expectedSeq !== coveredSeq
        ? 'pending'
        : 'ready';
  const revision = archive.revision + 1;
  const [next] = await tx
    .update(archives)
    .set({
      cause,
      coveredSeq,
      epoch,
      expectedSeq,
      missingReason,
      receivedSeq,
      revision,
      retryAt:
        !completedAt || status === 'incomplete'
          ? null
          : status === 'ready'
            ? coveredSeq > 0
              ? new Date()
              : null
            : checkAfter(completedAt),
      state: status,
      updatedAt: new Date(),
    })
    .where(eq(archives.operationId, operationId))
    .returning();
  await tx.insert(versions).values({ coveredSeq, operationId, revision, state: status });

  return next;
}
