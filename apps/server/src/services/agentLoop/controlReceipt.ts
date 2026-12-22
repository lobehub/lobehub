import { Code, ConnectError } from '@connectrpc/connect';
import type { LoopControlHead, LoopControlReceipt } from '@lobechat/types';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { commands, commandWindow } from '@/database/models/agentTurn/commands';
import { agentLoopOutbox as jobs, agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { liveOperationSource, loopAccessNotRevoked } from '@/database/utils/operationSource';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { controlService } from './delivery';
import { decode, fenced, type LoopState, type Scope, scopeKey, sha256 } from './state';

export type Change = { kind: string; id: string; digest: string; finish?: boolean };
export type Candidate = Omit<LoopControlReceipt, 'head' | 'phase'> & {
  ref: string;
  expiresAt: number;
};
const initial: LoopControlHead = { acceptedSeq: 0, generation: 0, epoch: 0, ref: '', revision: 0 };
const cursor = (h: LoopControlHead) => ({
  ...h,
  revision: BigInt(h.revision),
  acceptedSeq: BigInt(h.acceptedSeq),
  generation: BigInt(h.generation),
  epoch: BigInt(h.epoch),
});
const event = (ref: string) => 'control:' + ref;
const controlKey = (deployment: LoopDeployment, partition: string, turnId: string) => ({
  deploymentId: deployment.LOOP_DEPLOYMENT_ID,
  partition,
  turnId,
});

export function change(kind: string, id: string, ...payload: unknown[]): Change {
  return {
    kind,
    id,
    digest: sha256(
      JSON.stringify(payload, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ),
  };
}

function intent(
  deployment: LoopDeployment,
  turnId: string,
  record: Candidate | LoopControlReceipt,
) {
  const { partition, change: kind, previous, requestKey, digest } = record;
  return {
    key: controlKey(deployment, partition, turnId),
    previous: cursor(previous),
    kind,
    requestKey,
    digest,
    ref: 'head' in record ? record.head.ref : record.ref,
  };
}

/** No business data is visible in a prepared record. A new worker can
 * reconstruct this exact intent from the independent delivery after commit. */
export async function stage(
  deployment: LoopDeployment,
  owner: Scope,
  turnId: string,
  mutation: Change,
  previous = initial,
) {
  const { kind, id, digest } = mutation;
  const partition = sha256(scopeKey(owner));
  const requestKey = sha256(JSON.stringify([kind, id]));
  const ref = sha256(
    [
      'v1',
      deployment.LOOP_DEPLOYMENT_ID,
      partition,
      turnId,
      previous.ref,
      previous.revision,
      previous.epoch,
      previous.generation,
      previous.acceptedSeq,
      kind,
      requestKey,
      digest,
    ].join('\n'),
  );
  const record: Candidate = {
    kind: 'control',
    previous,
    change: kind,
    requestKey,
    digest,
    partition,
    ref,
    expiresAt: 0,
  };
  try {
    const prepared = await controlService(deployment).prepare(intent(deployment, turnId, record), {
      timeoutMs: 3000,
    });
    if (prepared.ref !== ref) fenced();
    record.expiresAt = Number(prepared.expiresAtMs);
  } catch (err) {
    // A stop, already dispatched receipt or terminal result must remain
    // recordable while the execution cache is unavailable. No new dispatch
    // is granted by this path.
    if (
      !mutation.finish ||
      !(err instanceof ConnectError) ||
      ![Code.Unavailable, Code.DeadlineExceeded].includes(err.code)
    )
      throw err;
  }
  return record;
}

export function describeControl(candidate: Candidate, state: LoopState): LoopControlReceipt {
  const { ref, expiresAt, previous, ...fields } = candidate;
  if (previous.ref !== (state.control?.ref ?? '') || (expiresAt !== 0 && expiresAt <= Date.now()))
    fenced();
  return {
    ...fields,
    previous,
    phase: state.phase,
    head: {
      ref,
      revision: previous.revision + 1,
      epoch: state.epoch,
      generation: state.generation,
      acceptedSeq: state.acceptedSeq,
    },
  };
}

// All writes below are inside the existing host transaction. The receipt
// contains only identities and cursor values. Commands remain in their input.
export async function confirmControl(
  db: LobeChatDatabase,
  turnId: string,
  state: LoopState,
  candidate: Candidate,
) {
  const receipt = describeControl(candidate, state);
  const [saved] = await db
    .update(op)
    .set({
      metadata: sql`jsonb_set(${op.metadata},'{loop,control}',${JSON.stringify(receipt.head)}::jsonb)`,
    })
    .where(
      and(
        eq(op.id, turnId),
        sql`${op.metadata}#>>'{loop,deploymentId}'=${state.deploymentId}`,
        sql`coalesce(${op.metadata}#>>'{loop,control,ref}','')=${candidate.previous.ref}`,
      ),
    )
    .returning({ id: op.id });
  if (!saved) fenced();
  await db.insert(jobs).values({
    deploymentId: state.deploymentId,
    eventId: event(candidate.ref),
    kind: 'control',
    handoff: receipt,
    turnId,
    generation: state.generation,
    acceptedSeq: state.acceptedSeq,
  });
  state.control = receipt.head;
  return receipt;
}

async function projection(db: LobeChatDatabase, turnId: string, receipt: LoopControlReceipt) {
  const { head, previous, phase } = receipt;
  if (phase === 'parked' || phase === 'committed' || head.acceptedSeq !== previous.acceptedSeq + 1)
    return;
  // A receipt points to the private request. Do not mirror tool results,
  // arguments or device grants into the command read cache.
  const [row] = await db
    .select({ wire: commands.command })
    .from(commands)
    .where(
      and(
        commandWindow(turnId, head.acceptedSeq, head.acceptedSeq),
        eq(commands.seq, head.acceptedSeq),
        sql`length(${commands.command})<=131072`,
      ),
    );
  if (!row) return;
  const command = decode(CommandSchema, row.wire);
  if (command.action || command.seq !== BigInt(head.acceptedSeq)) return;
  return Buffer.from(row.wire, 'base64');
}

export async function publishControl(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  ref: string,
) {
  const key = and(
    eq(jobs.deploymentId, deployment.LOOP_DEPLOYMENT_ID),
    eq(jobs.turnId, turnId),
    eq(jobs.eventId, event(ref)),
    eq(jobs.kind, 'control'),
    isNull(jobs.ackAt),
  );
  const [job] = await db
    .select({
      id: jobs.id,
      handoff: jobs.handoff,
      current: sql<string | null>`${op.metadata}#>>'{loop,control,ref}'`,
      live: sql<boolean>`${and(liveOperationSource(), loopAccessNotRevoked())}`,
    })
    .from(jobs)
    .leftJoin(op, eq(op.id, jobs.turnId))
    .where(key);
  if (!job) return;
  const receipt = job.handoff;
  if (receipt?.kind !== 'control' || receipt.head.ref !== ref) fenced();
  if (job.live && job.current === ref) {
    const client = controlService(deployment);
    const request = {
      intent: intent(deployment, turnId, receipt),
      head: cursor(receipt.head),
      phase: receipt.phase,
      command: await projection(db, turnId, receipt),
    };
    let accepted;
    try {
      accepted = await client.publish(request, { timeoutMs: 3000 });
    } catch (error) {
      if (
        !(error instanceof ConnectError) ||
        ![Code.Aborted, Code.FailedPrecondition].includes(error.code)
      )
        throw error;
      // Only the currently committed PG head can restore an expired prefix.
      const [current] = await db
        .select({ id: op.id })
        .from(op)
        .where(
          and(
            eq(op.id, turnId),
            liveOperationSource(),
            loopAccessNotRevoked(),
            sql`${op.metadata}#>>'{loop,control,ref}'=${ref}`,
          ),
        );
      if (!current) throw error;
      accepted = await client.publish({ ...request, restore: true }, { timeoutMs: 3000 });
    }
    if (accepted.ref !== ref || accepted.revision !== BigInt(receipt.head.revision)) fenced();
  } else if (!job.live) {
    await controlService(deployment).release(
      {
        key: controlKey(deployment, receipt.partition, turnId),
        through: cursor(receipt.previous.revision ? receipt.previous : receipt.head),
      },
      { timeoutMs: 3000 },
    );
  }
  await db
    .update(jobs)
    .set({ ackAt: new Date(), handoff: null })
    .where(and(key, eq(jobs.id, job.id)));
}

export async function publishCommitted(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  ref?: string,
) {
  if (!ref) return;
  try {
    await publishControl(db, deployment, turnId, ref);
  } catch {
    console.warn('[AgentLoop] Control delivery deferred');
  }
}

let nextShard = Math.floor(Math.random() * 32);

/** Redis may have a preparation while the host has lost the immediate
 * publish acknowledgement. A preparation alone cannot authorize a commit. */
export async function reconcileControls(db: LobeChatDatabase, deployment: LoopDeployment) {
  const shard = nextShard;
  nextShard = (shard + 1) % 32;
  const claimed = await controlService(deployment).claimPending(
    {
      deploymentId: deployment.LOOP_DEPLOYMENT_ID,
      shard,
      limit: 16,
    },
    { timeoutMs: 1500 },
  );
  for (const record of claimed.items) {
    if (!record.key || record.key.deploymentId !== deployment.LOOP_DEPLOYMENT_ID) continue;
    await publishCommitted(db, deployment, record.key.turnId, record.ref);
  }
}
