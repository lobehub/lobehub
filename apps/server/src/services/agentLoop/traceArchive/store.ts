import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import type { AgentTraceArchive } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  TraceAckSchema,
  type TraceBatch,
  type TraceSeal,
} from '@/server/modules/AgentLoop/proto/trace_pb';
import { FileS3 } from '@/server/modules/S3';
import { hostEncode, hostPhase, hostVolume } from '@/server/utils/loopHostObservation';

import { loopState } from '../state';
import {
  archiveRoot,
  encodeBatch,
  invalid,
  sequence,
  storeSegment,
  type TraceObjects,
} from './codec';
import { repairedReason } from './health';
import { type TerminalSignalEvent, TraceManifest } from './manifest';
import { canRetainTrace, summaryColumn, trackPrefix } from './registry';
import { discardRetiredUpload } from './retirement';
import { missingSteps, publishRevision, retentionDays } from './revision';

type TerminalSignals = Pick<TraceSeal, 'operationId' | 'turnId' | 'epoch' | 'expectedSeq'> & {
  completionEvents: TerminalSignalEvent[];
};
type Request = TraceBatch | TraceSeal | TerminalSignals;
type Segment = ReturnType<typeof encodeBatch>;

export { retentionDays } from './revision';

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

async function owner(db: LobeChatDatabase, deployment: LoopDeployment, request: Request) {
  if (!request.operationId || request.turnId !== request.operationId || !request.epoch) invalid();
  // Neither permission check needs usage, errors, app context or the
  // potentially large prompt and view fields embedded in the operation.
  const lookup = db
    .select({
      head: summaryColumn,
      completedAt: agentOperations.completedAt,
      createdAt: agentOperations.createdAt,
      metadata: sql<Record<string, unknown>>`jsonb_build_object('loop',
        case when jsonb_typeof(${agentOperations.metadata}->'loop') = 'object'
        then (${agentOperations.metadata}->'loop') - 'contextJson' - 'systemRole' end)`,
      userId: agentOperations.userId,
      topicId: agentOperations.topicId,
      workspaceId: agentOperations.workspaceId,
    })
    .from(agentOperations)
    .where(and(eq(agentOperations.id, request.operationId), canRetainTrace()));
  const [row] = await lookup;
  if (!row) denied();
  const state = loopState(row, deployment.LOOP_DEPLOYMENT_ID);
  if (!state || state.tracePolicy !== 'full') denied();
  if (
    'completionEvents' in request &&
    (!state.agentSignals ||
      state.agentShare ||
      state.accessRevoked ||
      state.phase !== 'committed' ||
      !state.traceSeq ||
      !request.completionEvents.length)
  )
    denied();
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
  const expiresAt = new Date(
    row.head?.expiresAt ?? row.createdAt.getTime() + retentionDays() * 86_400_000,
  );
  if (expiresAt.getTime() <= Date.now()) denied();
  return { epoch, expiresAt, row, state };
}

async function publish(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  objects: TraceObjects,
  request: Request,
  segment?: Segment,
) {
  const { operationId } = request;
  for (let attempt = 0; attempt < 8; attempt++) {
    const { epoch, expiresAt, state, row } = await owner(db, deployment, request);
    const deploymentId = deployment.LOOP_DEPLOYMENT_ID;
    const root = archiveRoot(JSON.stringify([row.workspaceId, row.userId]), operationId);
    if (segment && !segment.objectKey.startsWith(root)) denied();
    if (!segment && !row.head) await trackPrefix(db, deploymentId, operationId, root, expiresAt);
    const index = row.head
      ? await TraceManifest.open(objects, root, row.head.ref, operationId, row.head.revision)
      : TraceManifest.empty(objects, root, {
          operationId,
          epoch,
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
    if (archive.deploymentId !== deploymentId || archive.expiresAt <= new Date()) denied();
    let { expectedSeq, receivedSeq, coveredSeq, cause, missingReason } = archive;
    if (segment) {
      const end = segment.entries.at(-1)!.seq;
      if (end > coveredSeq + 4096 || (expectedSeq !== null && end > expectedSeq)) invalid();
      const before = await index.entries(segment.entries.map((item) => item.seq));
      const prior = new Map(before.map((row) => [row.seq, row.digest]));
      for (const entry of segment.entries) {
        if (prior.has(entry.seq) && prior.get(entry.seq) !== entry.digest) conflict();
      }
      const added = segment.entries.filter((entry) => !prior.has(entry.seq));
      if (!added.length) {
        const after = repairedReason(before, segment.objectKey, missingReason);
        if (after === missingReason) return ack(archive);
        missingReason = after;
      } else {
        await index.insert(added);
      }
      receivedSeq = Math.max(end, receivedSeq);
      coveredSeq = await index.covered(coveredSeq, receivedSeq);
      if (cause && missingReason === missingSteps && coveredSeq === expectedSeq)
        missingReason = null;
    } else if ('completionEvents' in request) {
      if (!index.attachCompletion(state.traceSeq, request.completionEvents)) return ack(archive);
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

    const next = await publishRevision(
      db,
      index,
      {
        ...archive,
        cause,
        coveredSeq,
        epoch: Math.max(epoch, archive.epoch),
        expectedSeq,
        missingReason,
        receivedSeq,
      },
      state.phase === 'committed' ? row.completedAt : null,
      state.epoch,
    );
    if (next) return ack(next);
  }
  throw new ConnectError('Concurrent trace publication', Code.Aborted);
}

export async function appendTrace(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  objects: TraceObjects,
  request: TraceBatch,
) {
  const { row, expiresAt, state } = await owner(db, deployment, request);
  if (!row.head)
    await trackPrefix(
      db,
      deployment.LOOP_DEPLOYMENT_ID,
      request.operationId,
      archiveRoot(JSON.stringify([row.workspaceId, row.userId]), request.operationId),
      expiresAt,
    );
  const segment = hostEncode('trace.encode', () =>
    encodeBatch(
      request,
      JSON.stringify([row.workspaceId, row.userId]),
      state.agentSignals && !state.agentShare ? (row.topicId ?? undefined) : undefined,
    ),
  );
  hostVolume('trace.raw', segment.bytes.byteLength);
  hostVolume('trace.steps', segment.entries.length);
  // No PG transaction remains open while the object service is slow.
  try {
    await storeSegment(objects, segment);
    return await hostPhase('trace.index', () => publish(db, deployment, objects, request, segment));
  } catch (error) {
    await discardRetiredUpload(db, request.operationId, objects, segment.objectKey);
    throw error;
  }
}

// Not a TraceService RPC. Only the host's authorized, committed outbox
// consumer may publish the results of a completion policy.
export function publishTerminalSignals(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  objects: TraceObjects,
  request: TerminalSignals,
) {
  return publish(db, deployment, objects, request);
}

export function sealTrace(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  request: TraceSeal,
  objects: TraceObjects = new FileS3(),
) {
  return publish(db, deployment, objects, request);
}

export { archiveSummaries } from './registry';
