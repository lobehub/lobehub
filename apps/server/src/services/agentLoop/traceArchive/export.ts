import { Readable } from 'node:stream';
import { createZstdCompress } from 'node:zlib';

import type { AgentTraceOperation } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';

import { agentLoopOutbox as jobs, agentOperations, dueQueue } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { FileS3 } from '@/server/modules/S3';

import { loopState } from '../state';
import { archiveRoot, type TraceObjects } from './codec';
import type { TraceManifest } from './manifest';
import { legacyCalls } from './pool';
import { assertRetained, type publication, publicationRecord, streamSteps } from './read';
import { scheduleArchiveCheck } from './reconcile';
import { checkAt, publishEvent, recordable, summaryColumn, unexpired } from './registry';
import { archivedParameters, readPool } from './resolve';
import { discardRetiredUpload, retireTraces } from './retirement';
import { checkAfter } from './revision';

// Serialize a compatibility file one step at a time. The object stream never
// passes through tRPC and a long run cannot pin every decompressed segment.
async function* legacyBytes(
  db: LobeChatDatabase,
  objects: TraceObjects,
  op: AgentTraceOperation,
  version: Awaited<ReturnType<typeof publication>>,
  index: TraceManifest,
) {
  const metadata = {
    agentId: op.agentId ?? undefined,
    completedAt: version.state === 'ready' ? op.completedAt?.getTime() : undefined,
    completionReason: version.state === 'ready' ? op.completionReason : 'waiting_for_human',
    error: op.error ?? undefined,
    loop: { engine: 'go-v1', ...version },
    model: op.model ?? undefined,
    operationId: op.id,
    provider: op.provider ?? undefined,
    startedAt: (op.startedAt ?? op.createdAt).getTime(),
    topicId: op.topicId ?? undefined,
    totalCost: Number(op.totalCost ?? 0),
    totalSteps: version.covered,
    totalTokens: op.totalTokens ?? 0,
    traceId: op.id,
    userId: op.userId,
  };
  yield Buffer.from(JSON.stringify(metadata).slice(0, -1) + ',"steps":[');
  const root = archiveRoot(JSON.stringify([op.workspaceId, op.userId]), op.id);
  const restore = legacyCalls(archivedParameters(db, objects, op.id, root, index));
  for await (const step of streamSteps(db, index)) {
    yield Buffer.from((step.stepIndex ? ',' : '') + JSON.stringify(await restore(step)));
  }
  yield Buffer.from(']}');
}

export async function exportTrace(
  db: LobeChatDatabase,
  op: AgentTraceOperation,
  objects: TraceObjects,
  revision?: number,
) {
  const root = archiveRoot(JSON.stringify([op.workspaceId, op.userId]), op.id);
  const { version, expiresAt, index } = await publicationRecord(
    db,
    { operationId: op.id, version: revision },
    root,
    objects,
  );
  if (!version.covered || !['ready', 'recording'].includes(version.state)) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'No continuous trace export available',
    });
  }
  if (version.state === 'recording') await readPool(index, version.covered);
  const key = `${root}snapshot-${version.version}.json.zst`;
  if (op.traceS3Key === key) return key;
  try {
    const source = Readable.from(legacyBytes(db, objects, op, version, index));
    const compressed = createZstdCompress();
    source.once('error', (error) => compressed.destroy(error));
    try {
      await objects.uploadStream(key, source.pipe(compressed), 'application/zstd', {
        private: true,
      });
    } finally {
      source.destroy();
      compressed.destroy();
    }
    // A previously authorized upload may finish after the retention sweep.
    // The key is derived from the confirmed owner and immutable revision.
    if (expiresAt.getTime() <= Date.now()) {
      await objects.deleteFile(key);
      throw new TRPCError({ code: 'NOT_FOUND' });
    }
    await assertRetained(db, op.id, root);
    if (version.state === 'ready' && op.completedAt) {
      await db.transaction(async (tx) => {
        const deploymentId = index.archive.deploymentId;
        const [published] = await tx
          .update(agentOperations)
          .set({ traceS3Key: key })
          .where(
            and(
              recordable(op.id, deploymentId),
              unexpired(),
              sql`${summaryColumn}->>'ref'=${index.previous}`,
            ),
          )
          .returning({ id: agentOperations.id });
        if (!published) throw new TRPCError({ code: 'NOT_FOUND' });
        await checkAt(tx, deploymentId, op.id, version.version, null);
        await publishEvent(tx, deploymentId, op.id, {
          event: 'export',
          revision: version.version,
          state: 'ready',
        });
      });
    }
    return key;
  } catch (error) {
    await discardRetiredUpload(db, op.id, objects, key);
    throw error;
  }
}

export async function drainArchives(
  db: LobeChatDatabase,
  deploymentId: string,
  objects?: TraceObjects,
) {
  const due = and(
    eq(jobs.kind, 'archive'),
    eq(jobs.deploymentId, deploymentId),
    isNull(jobs.ackAt),
    eq(dueQueue(jobs), 'archive'),
    lte(jobs.nextAt, sql`now()`),
  );
  const batch = await db.select().from(jobs).where(due).orderBy(asc(jobs.nextAt)).limit(8);
  for (const job of batch) {
    const owned = and(eq(jobs.id, job.id), eq(jobs.generation, job.generation));
    try {
      const [claimed] = await db
        .update(jobs)
        .set({ nextAt: sql`now()+interval '1 minute'` })
        .where(and(due, owned))
        .returning({ id: jobs.id });
      if (!claimed) continue;
      const [op] = await db
        .select()
        .from(agentOperations)
        .where(and(recordable(job.turnId, deploymentId), unexpired()));
      if (!op?.completedAt || op.traceS3Key) {
        await db.update(jobs).set({ ackAt: new Date() }).where(owned);
        continue;
      }
      const head = op.metadata?.loopTrace as { state: string } | undefined;
      if (head?.state !== 'ready') {
        await scheduleArchiveCheck(db, deploymentId, op.id, objects);
        continue;
      }
      // Avoid exporting the entire history twice when Seal and a terminal
      // signal are delivered together. Only the background export waits.
      // A failed policy cannot hold a ready snapshot past the grace period.
      if (checkAfter(op.completedAt) > new Date() && loopState(op, deploymentId)?.agentSignals) {
        const [pending] = await db
          .select({ id: jobs.id })
          .from(jobs)
          .where(
            and(
              eq(jobs.turnId, op.id),
              eq(jobs.deploymentId, deploymentId),
              eq(jobs.kind, 'signal'),
              isNull(jobs.ackAt),
            ),
          )
          .limit(1);
        if (pending) {
          await db
            .update(jobs)
            .set({ nextAt: sql`now()+interval '5 seconds'` })
            .where(and(owned, isNull(jobs.ackAt)));
          continue;
        }
      }
      await exportTrace(db, op, objects ?? new FileS3(), job.generation);
    } catch {
      console.warn('[AgentLoop] Trace maintenance deferred', { operationId: job.turnId });
    }
  }
  const more = await retireTraces(db, deploymentId, objects);
  return more || batch.length === 8;
}

export { purgeTracePage } from './purge';
