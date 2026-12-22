import type { AgentTraceArchive } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';

import type { TraceManifest } from './manifest';
import { PoolIntegrityError } from './pool';
import { publishRoot } from './registry';
import { readPool } from './resolve';

export const retentionDays = () => {
  const days = Number(process.env.LOOP_TRACE_RETENTION_DAYS);
  return Number.isSafeInteger(days) && days > 0 && days <= 3650 ? days : 30;
};

// Delayed ingestion is distinct from a lost batch. A late seal or the
// remaining steps can still produce a new version until retention ends.
export const checkAfter = (completedAt: Date) => new Date(completedAt.getTime() + 120_000);
export const missingSteps = 'accepted trace steps missing after grace period';

// All directory IO finishes before the short publication transaction.
export async function publishRevision(
  db: LobeChatDatabase,
  index: TraceManifest,
  archive: AgentTraceArchive,
  completedAt: Date | null,
  epoch: number,
) {
  const { coveredSeq, expectedSeq } = archive;
  let { missingReason } = archive;
  if (!missingReason && expectedSeq === coveredSeq) {
    try {
      await readPool(index, coveredSeq, true);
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
  const next = {
    ...archive,
    missingReason,
    revision,
    exportKey: null,
    state: status,
    retryAt:
      !completedAt || status === 'incomplete'
        ? null
        : status === 'ready'
          ? coveredSeq > 0
            ? new Date()
            : null
          : checkAfter(completedAt),
  };
  const ref = await index.save(next);
  if (await publishRoot(db, next, ref, index.previous, epoch)) return next;
}
