import { Readable } from 'node:stream';
import { createZstdCompress } from 'node:zlib';

import type { AgentTraceArchive, AgentTraceOperation } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, asc, eq, gt, lte, sql } from 'drizzle-orm';
import pMap from 'p-map';

import { agentLoopTraceArchives as archives, agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { FileS3 } from '@/server/modules/S3';

import { archiveRoot, type TraceObjects } from './codec';
import { legacyCalls } from './pool';
import { type publication, publicationRecord, streamSteps } from './read';
import { scheduleArchiveCheck } from './reconcile';
import { archivedParameters, readPool } from './resolve';
import { discardRetiredUpload } from './retirement';

// Serialize a compatibility file one step at a time. The object stream never
// passes through tRPC and a long run cannot pin every decompressed segment.
async function* legacyBytes(
  db: LobeChatDatabase,
  objects: TraceObjects,
  op: AgentTraceOperation,
  version: Awaited<ReturnType<typeof publication>>,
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
  const restore = legacyCalls(archivedParameters(db, objects, op.id, root));
  for await (const step of streamSteps(db, objects, op.id, version.covered, root)) {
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
  const { version, expiresAt } = await publicationRecord(
    db,
    { operationId: op.id, version: revision },
    root,
  );
  if (!version.covered || !['ready', 'recording'].includes(version.state)) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'No continuous trace export available',
    });
  }
  if (version.state === 'recording') await readPool(db, op.id, version.covered);
  const key = `${root}snapshot-${version.version}.json.zst`;
  if (op.traceS3Key === key) return key;
  try {
    const source = Readable.from(legacyBytes(db, objects, op, version));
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
    // Use the same operation -> archive lock order as ingestion. A requested
    // partial export never supersedes a final snapshot.
    await db.transaction(async (tx) => {
      await tx
        .select({ id: agentOperations.id })
        .from(agentOperations)
        .where(eq(agentOperations.id, op.id))
        .for('update');
      await publicationRecord(
        tx as unknown as LobeChatDatabase,
        { operationId: op.id, version: version.version },
        root,
      );
      if (version.state !== 'ready' || !op.completedAt) return;
      const [published] = await tx
        .update(archives)
        .set({ exportKey: key, retryAt: null, updatedAt: new Date() })
        .where(
          and(
            eq(archives.operationId, op.id),
            eq(archives.revision, version.version),
            gt(archives.expiresAt, new Date()),
          ),
        )
        .returning({ id: archives.operationId });
      if (!published) throw new TRPCError({ code: 'NOT_FOUND' });
      await tx
        .update(agentOperations)
        .set({ traceS3Key: key })
        .where(eq(agentOperations.id, op.id));
    });
    return key;
  } catch (error) {
    await discardRetiredUpload(db, op.id, objects, key);
    throw error;
  }
}

async function expire(db: LobeChatDatabase, objects: TraceObjects, archive: AgentTraceArchive) {
  const id = archive.operationId;
  const now = new Date();
  const expired = and(
    eq(archives.operationId, id),
    eq(archives.deploymentId, archive.deploymentId),
    lte(archives.expiresAt, now),
  );
  const root = await db.transaction(async (tx) => {
    const [op] = await tx
      .select({
        traceS3Key: agentOperations.traceS3Key,
        userId: agentOperations.userId,
        workspaceId: agentOperations.workspaceId,
      })
      .from(agentOperations)
      .where(
        and(
          eq(agentOperations.id, id),
          sql`${agentOperations.metadata}->'loop'->>'deploymentId' = ${archive.deploymentId}`,
        ),
      )
      .for('update');
    if (!op) return;
    const [retired] = await tx
      .update(archives)
      .set({ state: 'expired', retryAt: null, updatedAt: now })
      .where(expired)
      .returning({ key: archives.exportKey });
    if (!retired) return;
    const prefix = archiveRoot(JSON.stringify([op.workspaceId, op.userId]), id);
    if (op.traceS3Key && op.traceS3Key === retired.key && op.traceS3Key.startsWith(prefix))
      await tx.update(agentOperations).set({ traceS3Key: null }).where(eq(agentOperations.id, id));
    return prefix;
  });
  if (!root) return;
  // A partial export and a PUT interrupted before index publication have
  // no row in the step index. Sweep one page under the confirmed owner only.
  // Keep the expired archive until all deletes have been acknowledged.
  if (await purgeTracePage(objects, root))
    await db.delete(archives).where(and(expired, eq(archives.state, 'expired')));
}

/** A permanent workspace deletion may have removed both database rows.
 * In that case the trigger preserves only the hashed tenant/operation path. */
export async function purgeTracePage(
  objects: Pick<TraceObjects, 'listFileKeys' | 'deleteFile'>,
  root: string,
) {
  if (!/^agent-traces\/v1\/[a-f0-9]{64}\/[a-f0-9]{64}\/$/.test(root))
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid archive prefix' });
  const keys = await objects.listFileKeys(root, 65);
  const owned = keys
    .filter(
      (key) =>
        key.startsWith(root) &&
        /^(?:[a-f0-9]{64}|snapshot-[1-9]\d*\.json)\.zst$/.test(key.slice(root.length)),
    )
    .slice(0, 64);
  // Stop issuing deletes on storage failure but let in-flight requests
  // settle before the next page starts. The failed page stays retryable.
  const failures: unknown[] = [];
  await pMap(
    owned,
    async (key) => {
      if (failures.length) return;
      try {
        await objects.deleteFile(key);
      } catch (error) {
        failures.push(error);
      }
    },
    { concurrency: 4 },
  );
  if (failures.length) throw failures[0];
  return keys.length < 65;
}

export async function drainArchives(
  db: LobeChatDatabase,
  deploymentId: string,
  objects?: TraceObjects,
) {
  const now = new Date();
  const deployment = eq(archives.deploymentId, deploymentId);
  // Independent index walks prevent a backlog of missing exports from
  // starving expiration, and vice versa.
  const [due, retired] = await Promise.all([
    db
      .select()
      .from(archives)
      .where(and(deployment, lte(archives.retryAt, now), gt(archives.expiresAt, now)))
      .orderBy(asc(archives.retryAt))
      .limit(8),
    db
      .select()
      .from(archives)
      .where(and(deployment, lte(archives.expiresAt, now)))
      .orderBy(asc(archives.expiresAt))
      .limit(8),
  ]);
  for (const archive of [...due, ...retired]) {
    try {
      if (archive.expiresAt <= now) {
        await expire(db, objects ?? new FileS3(), archive);
        continue;
      }
      const [claimed] = await db
        .update(archives)
        .set({ retryAt: new Date(Date.now() + 60_000) })
        .where(
          and(
            eq(archives.operationId, archive.operationId),
            eq(archives.state, archive.state),
            deployment,
            eq(archives.revision, archive.revision),
            lte(archives.retryAt, new Date()),
            gt(archives.expiresAt, new Date()),
          ),
        )
        .returning({ operationId: archives.operationId });
      if (!claimed) continue;
      if (archive.state !== 'ready') {
        await scheduleArchiveCheck(db, deploymentId, archive.operationId);
        continue;
      }
      const [op] = await db
        .select()
        .from(agentOperations)
        .where(eq(agentOperations.id, claimed.operationId));
      if (!op?.completedAt) continue;
      await exportTrace(db, op, objects ?? new FileS3(), archive.revision);
    } catch {
      console.warn('[AgentLoop] Trace maintenance deferred', { operationId: archive.operationId });
    }
  }
}
