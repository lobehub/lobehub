import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import type { AgentTraceArchive } from '@lobechat/types';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';

import {
  agentLoopTraceArchives as archives,
  agentLoopTraceSteps as steps,
  agentLoopTraceVersions as versions,
  agentOperations,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  TraceAckSchema,
  type TraceBatch,
  type TraceSeal,
} from '@/server/modules/AgentLoop/proto/trace_pb';
import { hostEncode, hostPhase, hostVolume } from '@/server/utils/loopHostObservation';

import { loopState } from '../state';
import { encodeBatch, invalid, sequence, storeSegment, type TraceObjects } from './codec';
import { repairedReason } from './health';
import { PoolIntegrityError } from './pool';
import { checkAfter, missingSteps, retentionDays } from './reconcile';
import { readPool } from './resolve';

type Request = TraceBatch | TraceSeal;
type Segment = ReturnType<typeof encodeBatch>;

export { retentionDays } from './reconcile';

function denied(): never {
  throw new ConnectError('Trace recording unavailable', Code.PermissionDenied);
}

function conflict(): never {
  throw new ConnectError('Trace key reused with different content', Code.AlreadyExists);
}

function ack(record: AgentTraceArchive) {
  return create(TraceAckSchema, {
    acceptedSeq: BigInt(record.receivedSeq),
    coveredSeq: BigInt(record.coveredSeq),
    state: record.state,
    version: String(record.revision),
  });
}

async function owner(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  request: Request,
  lock: boolean,
) {
  if (!request.operationId || request.turnId !== request.operationId || !request.epoch) invalid();
  // Neither permission check needs usage, errors, app context or the
  // potentially large prompt and view fields embedded in the operation.
  const lookup = db
    .select({
      completedAt: agentOperations.completedAt,
      createdAt: agentOperations.createdAt,
      metadata: sql<Record<string, unknown>>`jsonb_build_object('loop',
        case when jsonb_typeof(${agentOperations.metadata}->'loop') = 'object'
        then (${agentOperations.metadata}->'loop') - 'contextJson' - 'systemRole' end)`,
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
    })
    .from(agentOperations)
    .where(eq(agentOperations.id, request.operationId));
  const [row] = lock ? await lookup.for('share') : await lookup;
  if (!row) denied();
  const state = loopState(row, deployment.LOOP_DEPLOYMENT_ID);
  if (!state || state.tracePolicy !== 'full') denied();
  const epoch = sequence(request.epoch);
  const end =
    'steps' in request ? sequence(request.steps.at(-1)?.seq ?? 0n) : sequence(request.expectedSeq);
  if (
    epoch > state.epoch ||
    (epoch < state.epoch && (!('steps' in request) || end > state.traceSeq)) ||
    (state.phase === 'committed' && end > state.traceSeq) ||
    (!('steps' in request) && state.phase === 'committed' && end !== state.traceSeq)
  )
    throw new ConnectError('Trace range is outside the accepted epoch', Code.FailedPrecondition);
  const expiresAt = new Date(row.createdAt.getTime() + retentionDays() * 86_400_000);
  if (expiresAt.getTime() <= Date.now()) denied();
  return { epoch, expiresAt, row, state };
}

// Read forward from the contiguous watermark. An out-of-order last segment
// must never mark the archive ready before the missing middle arrives.
async function covered(db: LobeChatDatabase, operationId: string, start: number) {
  let last = start;
  while (true) {
    const rows = await db
      .select({ seq: steps.seq })
      .from(steps)
      .where(and(eq(steps.operationId, operationId), gt(steps.seq, last)))
      .orderBy(asc(steps.seq))
      .limit(512);
    for (const row of rows) {
      if (row.seq !== last + 1) return last;
      last = row.seq;
    }
    if (rows.length < 512) return last;
  }
}

async function publish(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  request: Request,
  segment?: Segment,
) {
  const { operationId } = request;
  return db.transaction(async (tx) => {
    const connection = tx as unknown as LobeChatDatabase;
    const { epoch, expiresAt, state, row } = await owner(connection, deployment, request, true);
    await tx
      .insert(archives)
      .values({
        deploymentId: deployment.LOOP_DEPLOYMENT_ID,
        epoch,
        expiresAt,
        operationId,
        state: 'recording',
      })
      .onConflictDoNothing();
    const [archive] = await tx
      .select()
      .from(archives)
      .where(eq(archives.operationId, operationId))
      .for('update');
    if (
      archive.deploymentId !== deployment.LOOP_DEPLOYMENT_ID ||
      archive.expiresAt.getTime() <= Date.now() ||
      archive.state === 'expired'
    )
      denied();

    let { expectedSeq, receivedSeq, coveredSeq, cause, missingReason } = archive;
    if (segment) {
      const end = segment.entries.at(-1)!.seq;
      if (end > coveredSeq + 4096 || (expectedSeq !== null && end > expectedSeq)) invalid();
      const before = await tx
        .select({ digest: steps.digest, seq: steps.seq })
        .from(steps)
        .where(
          and(
            eq(steps.operationId, operationId),
            inArray(
              steps.seq,
              segment.entries.map((entry) => entry.seq),
            ),
          ),
        );
      const prior = new Map(before.map((row) => [row.seq, row.digest]));
      for (const entry of segment.entries) {
        if (prior.has(entry.seq) && prior.get(entry.seq) !== entry.digest) conflict();
      }
      const added = segment.entries.filter((entry) => !prior.has(entry.seq));
      if (!added.length) {
        const after = await repairedReason(
          connection,
          operationId,
          segment.objectKey,
          missingReason,
        );
        if (after === missingReason) return ack(archive);
        missingReason = after;
      } else {
        await tx.insert(steps).values(added);
      }
      receivedSeq = Math.max(end, receivedSeq);
      coveredSeq = await covered(connection, operationId, coveredSeq);
      if (cause && missingReason === missingSteps && coveredSeq === expectedSeq)
        missingReason = null;
    } else if ('expectedSeq' in request) {
      const end = sequence(request.expectedSeq);
      if (
        end < receivedSeq ||
        (cause && cause !== request.status) ||
        (expectedSeq !== null && expectedSeq !== end)
      )
        conflict();
      if (
        ![
          'done',
          'error',
          'interrupted',
          'waiting_for_human',
          'cancelled',
          'max_steps',
          'cost_limit',
          'tool_call_repeat_limit',
        ].includes(request.status)
      )
        invalid();
      const reason = request.incomplete
        ? `producer: ${request.reason.slice(0, 118) || 'incomplete'}`
        : null;
      if (
        cause &&
        expectedSeq === end &&
        (reason === missingReason ||
          (!request.incomplete &&
            (missingReason === missingSteps || missingReason === 'incomplete context references')))
      )
        return ack(archive);
      if (archive.state === 'ready' && request.incomplete) conflict();
      expectedSeq = end;
      cause = request.status;
      missingReason = reason;
    }

    if (!missingReason && expectedSeq === coveredSeq) {
      try {
        await readPool(connection, operationId, coveredSeq, true);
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
        epoch: Math.max(epoch, archive.epoch),
        expectedSeq,
        missingReason,
        receivedSeq,
        revision,
        retryAt:
          state.phase !== 'committed' || !row.completedAt || status === 'incomplete'
            ? null
            : status === 'ready'
              ? coveredSeq > 0
                ? new Date()
                : null
              : checkAfter(row.completedAt),
        state: status,
        updatedAt: new Date(),
      })
      .where(eq(archives.operationId, operationId))
      .returning();
    await tx.insert(versions).values({ coveredSeq, operationId, revision, state: status });
    return ack(next);
  });
}

export async function appendTrace(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  objects: TraceObjects,
  request: TraceBatch,
) {
  const { row } = await owner(db, deployment, request, false);
  const segment = hostEncode('trace.encode', () =>
    encodeBatch(request, JSON.stringify([row.workspaceId, row.userId])),
  );
  hostVolume('trace.raw', segment.bytes.byteLength);
  hostVolume('trace.steps', segment.entries.length);
  // No PG transaction remains open while the object service is slow.
  await storeSegment(objects, segment);
  return hostPhase('trace.index', () => publish(db, deployment, request, segment));
}

export function sealTrace(db: LobeChatDatabase, deployment: LoopDeployment, request: TraceSeal) {
  return publish(db, deployment, request);
}

export async function archiveSummaries(db: LobeChatDatabase, ids: string[]) {
  if (!ids.length) return new Map();
  const rows = await db
    .select({
      covered: archives.coveredSeq,
      expected: archives.expectedSeq,
      id: archives.operationId,
      state: sql<string>`case when ${archives.expiresAt} <= now() then 'expired' else ${archives.state} end`,
      version: archives.revision,
    })
    .from(archives)
    .where(inArray(archives.operationId, ids));
  return new Map(rows.map((row) => [row.id, row]));
}
