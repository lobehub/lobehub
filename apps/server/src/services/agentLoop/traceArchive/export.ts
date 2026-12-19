import { Readable } from 'node:stream';
import { createZstdCompress } from 'node:zlib';

import type { AgentTraceArchive, AgentTraceOperation } from '@lobechat/types';
import { and, asc, eq, gt, isNotNull, lt, lte, or } from 'drizzle-orm';

import {
  agentLoopTraceArchives as archives,
  agentLoopTraceSteps as steps,
  agentOperations,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { FileS3 } from '@/server/modules/S3';

import { archiveRoot, type TraceObjects } from './codec';
import { legacyCalls } from './pool';
import { publication, streamSteps } from './read';
import { readPool } from './resolve';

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
  const restore = legacyCalls();
  const root = archiveRoot(JSON.stringify([op.workspaceId, op.userId]), op.id);
  for await (const step of streamSteps(db, objects, op.id, version.covered, root)) {
    yield Buffer.from((step.stepIndex ? ',' : '') + JSON.stringify(restore(step)));
  }
  yield Buffer.from(']}');
}

export async function exportTrace(
  db: LobeChatDatabase,
  op: AgentTraceOperation,
  objects: TraceObjects,
  revision?: number,
) {
  const version = await publication(db, { operationId: op.id, version: revision });
  if (!version.covered || !['ready', 'recording'].includes(version.state)) {
    throw new Error('No continuous trace export available');
  }
  if (version.state === 'recording') await readPool(db, op.id, version.covered);
  const root = archiveRoot(JSON.stringify([op.workspaceId, op.userId]), op.id);
  const key = `${root}snapshot-${version.version}.json.zst`;
  if (op.traceS3Key === key) return key;
  const source = Readable.from(legacyBytes(db, objects, op, version));
  const compressed = createZstdCompress();
  source.once('error', (error) => compressed.destroy(error));
  try {
    await objects.uploadStream(key, source.pipe(compressed), 'application/zstd', { private: true });
  } finally {
    source.destroy();
    compressed.destroy();
  }
  // A requested partial export never supersedes a final snapshot.
  if (version.state === 'ready' && op.completedAt) {
    await db.transaction(async (tx) => {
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
      if (published)
        await tx
          .update(agentOperations)
          .set({ traceS3Key: key })
          .where(eq(agentOperations.id, op.id));
    });
  }
  return key;
}

async function expire(db: LobeChatDatabase, objects: TraceObjects, archive: AgentTraceArchive) {
  const id = archive.operationId;
  await db.transaction(async (tx) => {
    await tx
      .update(archives)
      .set({ state: 'expired', retryAt: null, updatedAt: new Date() })
      .where(eq(archives.operationId, id));
    await tx.update(agentOperations).set({ traceS3Key: null }).where(eq(agentOperations.id, id));
  });
  // Keep the index until deletion is acknowledged. If deletion fails, the
  // archive remains unreadable and a later pass can reclaim the same keys.
  const rows = await db
    .selectDistinct({ key: steps.objectKey })
    .from(steps)
    .where(eq(steps.operationId, id))
    .limit(64);
  for (const { key } of rows) {
    await objects.deleteFile(key);
    await db.delete(steps).where(and(eq(steps.operationId, id), eq(steps.objectKey, key)));
  }
  if (rows.length === 64) return;
  if (archive.exportKey) await objects.deleteFile(archive.exportKey);
  await db.delete(archives).where(eq(archives.operationId, id));
}

export async function drainArchives(
  db: LobeChatDatabase,
  deploymentId: string,
  objects?: TraceObjects,
) {
  const now = new Date();
  const rows = await db
    .select()
    .from(archives)
    .where(
      and(
        eq(archives.deploymentId, deploymentId),
        or(
          lte(archives.expiresAt, now),
          and(isNotNull(archives.retryAt), lte(archives.retryAt, now)),
        ),
      ),
    )
    .orderBy(asc(archives.retryAt), asc(archives.expiresAt))
    .limit(8);
  for (const archive of rows) {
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
            eq(archives.state, 'ready'),
            lt(archives.retryAt, new Date()),
          ),
        )
        .returning({ operationId: archives.operationId });
      if (!claimed) continue;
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
