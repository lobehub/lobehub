import { eq, sql } from 'drizzle-orm';

import { agentLoopOutbox as jobs, agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { FileS3 } from '@/server/modules/S3';

import { loopState } from '../state';
import { archiveRoot, type TraceObjects } from './codec';
import { TraceManifest } from './manifest';
import { canRetainTrace, checkAt, summaryColumn, trackPrefix } from './registry';
import { checkAfter, missingSteps, publishRevision, retentionDays } from './revision';

const missingSeal = 'trace seal missing after grace period';

// Settlement is the durable fallback when the producer never sent its seal.
// A changed root must be re-read, never overwritten by an earlier observation.
export async function scheduleArchiveCheck(
  db: LobeChatDatabase,
  deploymentId: string,
  operationId: string,
  storage?: TraceObjects,
) {
  for (let count = 0; count < 6; count++) {
    const [row] = await db
      .select({
        createdAt: op.createdAt,
        completedAt: op.completedAt,
        traceS3Key: op.traceS3Key,
        userId: op.userId,
        workspaceId: op.workspaceId,
        head: summaryColumn,
        retain: sql<boolean>`(${canRetainTrace()})`,
        metadata: sql<Record<string, unknown>>`jsonb_build_object('loop',${op.metadata}->'loop')`,
      })
      .from(op)
      .where(eq(op.id, operationId));
    const state = row && loopState(row, deploymentId);
    if (!row?.retain || !state || state.tracePolicy !== 'full') {
      await db
        .update(jobs)
        .set({ nextAt: sql`now()` })
        .where(
          sql`${jobs.turnId}=${operationId} and ${jobs.deploymentId}=${deploymentId} and ${jobs.kind}='purge' and ${jobs.ackAt} is null`,
        );
      return;
    }
    if (!row.completedAt || state.phase !== 'committed') return;
    const { head, completedAt } = row;
    const expiresAt = new Date(
      head?.expiresAt ?? row.createdAt.getTime() + retentionDays() * 86400000,
    );
    if (expiresAt <= new Date()) return;
    const due = checkAfter(completedAt);
    const now = new Date();
    const root = archiveRoot(JSON.stringify([row.workspaceId, row.userId]), operationId);
    if (!head) await trackPrefix(db, deploymentId, operationId, root, expiresAt);
    const objects = storage ?? new FileS3();
    const index = head
      ? await TraceManifest.open(objects, root, head.ref, operationId, head.revision)
      : TraceManifest.empty(objects, root, {
          operationId,
          epoch: state.epoch,
          deploymentId,
          expiresAt,
          state: 'recording',
          cause: null,
          coveredSeq: 0,
          receivedSeq: 0,
          expectedSeq: null,
          missingReason: null,
          revision: 0,
          retryAt: null,
          exportKey: null,
        });
    const archive = index.archive;
    if (archive.state === 'incomplete' || archive.deploymentId !== deploymentId) return;
    const seal = state.traceSeq > 0 ? state.traceSealStatus : undefined;
    const matches = archive.expectedSeq === state.traceSeq;
    const stale = archive.expectedSeq !== null && !matches;
    if (matches && archive.state === 'ready') {
      if (
        archive.coveredSeq &&
        row.traceS3Key !== root + 'snapshot-' + archive.revision + '.json.zst'
      ) {
        await db.transaction(async (tx) => {
          const [current] = await tx
            .select({ head: summaryColumn })
            .from(op)
            .where(eq(op.id, operationId))
            .for('update');
          if (current?.head?.revision === archive.revision)
            await checkAt(tx, deploymentId, operationId, archive.revision, 'now');
        });
      }
      return;
    }
    if (stale) {
      archive.cause = null;
      archive.expectedSeq = state.traceSeq;
      archive.missingReason = 'trace seal does not match committed range';
    } else if (
      seal &&
      !archive.cause &&
      archive.expectedSeq === null &&
      archive.epoch <= state.epoch &&
      archive.receivedSeq <= state.traceSeq
    ) {
      archive.cause = seal;
      archive.epoch = state.epoch;
      archive.expectedSeq = state.traceSeq;
      if (due <= now && archive.coveredSeq !== state.traceSeq) archive.missingReason = missingSteps;
    } else if (due <= now) {
      archive.expectedSeq = state.traceSeq;
      archive.missingReason = archive.cause ? missingSteps : missingSeal;
    } else if (head) {
      // The operation may have committed after the last producer write.
      await db.transaction(async (tx) => {
        const [latest] = await tx
          .select({ head: summaryColumn })
          .from(op)
          .where(eq(op.id, operationId))
          .for('update');
        if (latest?.head?.ref === head.ref)
          await checkAt(tx, deploymentId, operationId, head.revision, due);
      });
      return;
    }
    if (await publishRevision(db, index, archive, completedAt, state.epoch)) return;
  }
  throw new Error('Concurrent trace update');
}
