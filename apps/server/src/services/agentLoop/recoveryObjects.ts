import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, type ConnectRouter } from '@connectrpc/connect';
import { and, desc, eq, sql } from 'drizzle-orm';

import { agentLoopOutbox as jobs } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { fileEnv } from '@/envs/file';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type RecoveryObject,
  type RecoveryObjectRef,
  RecoveryObjectRefSchema,
  RecoveryObjectSchema,
  RecoveryObjectService,
} from '@/server/modules/AgentLoop/proto/recovery_pb';
import { FileS3 } from '@/server/modules/S3';

import {
  activeSnapshots,
  ready,
  retireSnapshots,
  revision,
  type Snapshot,
  snapshotKey,
} from './snapshotRegistry';
import { assertEpoch, fenced, invalid, type LockedTurn, scopeKey, sha256 } from './state';
import { assertStillAuthorized, readTurn, withLockedTurn } from './transaction';

type Objects = Pick<FileS3, 'getFileByteArray' | 'uploadBuffer'>;
const maxBytes = 6 * 1024 * 1024;
const unavailable = () => new ConnectError('Recovery object not available', Code.Unavailable);
const epochOf = (n: number) => sql`${jobs.handoff}->>'epoch'=${String(n)}`;
const unexpired = sql`(${jobs.handoff}->>'expiresAt')::bigint>extract(epoch from clock_timestamp())*1000`;

function storage() {
  if (!fileEnv.S3_BUCKET) throw unavailable();
  return new FileS3();
}

async function check(turn: LockedTurn, ref: RecoveryObjectRef, fetch = false) {
  const { state } = turn;
  assertEpoch(state, ref.epoch, fetch ? 'sync' : 'effect');
  if (
    state.generation !== Number(ref.generation) ||
    !ref.workerId ||
    state.workerId !== ref.workerId ||
    !ref.claimId ||
    ref.claimId !== state.claimId ||
    state.checkpointStoreId !== state.deploymentId ||
    state.accessRevoked ||
    state.stopRequested
  )
    fenced();
  if (fetch && (!state.leaseTransfer || state.leaseTransfer.acknowledged)) fenced();
  await assertStillAuthorized(turn);
}
async function read(objects: Objects, key: string, digest: string) {
  const raw = await objects.getFileByteArray(key, {
    maxBytes,
    abortSignal: AbortSignal.timeout(10000),
  });
  if (!raw.length || raw.length > maxBytes || sha256(raw) !== digest)
    throw new ConnectError('Invalid recovery object', Code.DataLoss);
  return raw;
}

/** The worker supplies a sealed checkpoint, never an object path. Reserve a
 * deletion ticket before starting IO. Commit visibility only after read-back. */
export async function storeSnapshot(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  input: RecoveryObject,
  objects: Objects = storage(),
) {
  const { ref, body } = input;
  if (
    !ref ||
    ref.revision <= 0n ||
    ref.revision > BigInt(Number.MAX_SAFE_INTEGER) ||
    !body.length ||
    body.length > maxBytes ||
    sha256(body) !== ref.digest
  )
    invalid();
  const { turnId } = ref;
  const deploymentId = deployment.LOOP_DEPLOYMENT_ID;
  const eventId =
    'snapshot:' + sha256(JSON.stringify([turnId, String(ref.epoch), String(ref.revision)]));
  const reserved = await withLockedTurn(db, deployment, turnId, async (turn) => {
    await check(turn, ref);
    const info: Snapshot = {
      kind: 'snapshot',
      partition: sha256(scopeKey(turn.row)),
      epoch: turn.state.epoch,
      claim: sha256(ref.claimId),
      revision: Number(ref.revision),
      digest: ref.digest,
      ready: false,
      expiresAt: Date.now() + 60 * 60 * 1000,
    };
    const [item] = await turn.db
      .insert(jobs)
      .values({
        deploymentId,
        turnId,
        eventId,
        kind: 'snapshot',
        generation: turn.state.generation,
        acceptedSeq: turn.state.acceptedSeq,
        handoff: info,
        nextAt: sql`now()+interval '3 minutes'`,
      })
      .onConflictDoNothing()
      .returning({ id: jobs.id });
    if (item) return { ...item, info };
    const [prior] = await turn.db
      .select({ entry: jobs.handoff })
      .from(jobs)
      .where(
        and(activeSnapshots(turnId, deploymentId), eq(jobs.eventId, eventId), unexpired, ready),
      );
    if (
      prior?.entry?.kind !== 'snapshot' ||
      prior.entry.digest !== ref.digest ||
      prior.entry.claim !== info.claim
    )
      fenced();
    return;
  });
  if (!reserved) return ref;
  const { id, info } = reserved;
  const key = snapshotKey(deploymentId, turnId, info);
  // A process can be suspended after reserving the key. Do not start a
  // fresh PUT if a sweeper has taken it or the reservation has timed out.
  const [live] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        activeSnapshots(turnId, deploymentId),
        eq(jobs.id, id),
        eq(jobs.attempts, 0),
        sql`${jobs.nextAt}>clock_timestamp()`,
        unexpired,
      ),
    );
  if (!live) fenced();
  await objects.uploadBuffer(
    key,
    Buffer.from(body),
    'application/octet-stream',
    'private, no-store',
    { private: true, ifNoneMatch: '*', abortSignal: AbortSignal.timeout(10000) },
  );
  await read(objects, key, ref.digest);
  await withLockedTurn(db, deployment, turnId, async (turn) => {
    await check(turn, ref);
    const [newer] = await turn.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          activeSnapshots(turnId, deploymentId),
          epochOf(info.epoch),
          sql`${revision}>${info.revision}`,
          ready,
        ),
      )
      .limit(1);
    if (newer) fenced();
    const [published] = await turn.db
      .update(jobs)
      .set({ handoff: { ...info, ready: true, uploaded: true }, nextAt: new Date(info.expiresAt) })
      .where(
        and(
          eq(jobs.id, id),
          activeSnapshots(turnId, deploymentId),
          sql`${jobs.attempts}=0`,
          unexpired,
        ),
      )
      .returning({ id: jobs.id });
    if (!published) fenced();
    await retireSnapshots(turn.db, turnId, deploymentId, {
      generation: turn.state.generation,
      revision: info.revision,
    });
  });
  return ref;
}

export async function fetchSnapshot(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  request: RecoveryObjectRef,
  objects: Objects = storage(),
) {
  const { turnId } = request;
  const deploymentId = deployment.LOOP_DEPLOYMENT_ID;
  const turn = await readTurn(db, deployment, turnId);
  await check(turn, request, true);
  const src = turn.state.leaseTransfer!;
  const current = and(
    activeSnapshots(turnId, deploymentId),
    epochOf(src.priorEpoch),
    eq(jobs.generation, src.priorGeneration),
    ready,
    unexpired,
    sql`${jobs.handoff}->>'claim'=${sha256(src.priorClaimId)}`,
  );
  const [job] = await db
    .select({ id: jobs.id, entry: jobs.handoff })
    .from(jobs)
    .where(current)
    .orderBy(desc(revision))
    .limit(1);
  const info = job?.entry;
  if (info?.kind !== 'snapshot' || info.partition !== sha256(scopeKey(turn.row)))
    throw new ConnectError('No recoverable snapshot', Code.NotFound);
  if (
    (request.revision && BigInt(info.revision) !== request.revision) ||
    (request.digest && request.digest !== info.digest)
  )
    fenced();
  const body = await read(objects, snapshotKey(deploymentId, turnId, info), info.digest);
  await withLockedTurn(db, deployment, turnId, async (snapshot) => {
    await check(snapshot, request, true);
    const [live] = await snapshot.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(current, eq(jobs.id, job.id)));
    if (!live) fenced();
  });
  return create(RecoveryObjectSchema, {
    body,
    ref: create(RecoveryObjectRefSchema, {
      turnId,
      claimId: src.priorClaimId,
      generation: BigInt(src.priorGeneration),
      epoch: BigInt(src.priorEpoch),
      revision: BigInt(info.revision),
      digest: info.digest,
    }),
  });
}

export function registerRecovery(
  router: ConnectRouter,
  db: LobeChatDatabase,
  deployment: LoopDeployment,
) {
  router.service(RecoveryObjectService, {
    store: (request) => storeSnapshot(db, deployment, request),
    fetch: (request) => fetchSnapshot(db, deployment, request),
  });
}
