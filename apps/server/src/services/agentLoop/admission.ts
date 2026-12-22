import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { Code, ConnectError } from '@connectrpc/connect';
import type { AgentShareVisitorIds, LoopReservation } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq, sql } from 'drizzle-orm';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { rebindAgentRunFee, releaseAgentRunFee } from '@/business/server/agent-run/runFee';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { attachedOperationSource, hasLoopState } from '@/database/utils/operationSource';

import { bindRunFee, claimRunFee, type RunFeeClaim } from '../aiAgent/pipeline/runFee';
import { bindRunSlot, claimRunSlot, type RunSlotClaim } from '../aiAgent/pipeline/runSlot';
import { bindRuntime, connection, executionDeployment, records } from './execution';
import { hostTurnId } from './identity';
import { type Scope } from './state';
import { acknowledge, claim, peek, type Pending, retry, schedule } from './work';

type Admission = {
  holdRequested: boolean;
  slotMode: 'enforced' | 'counted' | 'exempt';
  deploymentId: string;
  digest: string;
  userId: string;
  turnId: string;
};
type Ticket = Pick<Admission, 'deploymentId' | 'turnId'> & { holderId: string };
export type Grant = {
  fresh: boolean;
  check: (model?: string, provider?: string, agentShare?: AgentShareVisitorIds) => void;
  reserve: (model?: string, provider?: string, agentShare?: AgentShareVisitorIds) => Promise<void>;
  bind: (
    tx: LobeChatDatabase,
    branch: NonNullable<LoopReservation['branch']>,
    startedAt: Date,
  ) => Promise<void>;
};

function unavailable(): never {
  throw new TRPCError({
    code: 'CONFLICT',
    message: 'This command is being admitted or reconciled.',
  });
}

const reservationId = (turnId: string) => 'admit:' + turnId;
const exists = async (db: LobeChatDatabase, turnId: string) =>
  !!(
    await db
      .select({ id: agentOperations.id })
      .from(agentOperations)
      .where(and(eq(agentOperations.id, turnId), hasLoopState()))
      .limit(1)
  )[0];

// Retries use the deterministic operation key even after execution retirement.
// Reauthorization and the immutable command digest are checked by the caller.
export async function hasPriorAdmission(
  scope: Scope & { db: LobeChatDatabase },
  commandId: string,
  deploymentId?: string,
) {
  const turnId = hostTurnId(scope, commandId);
  if (await exists(scope.db, turnId)) return true;
  if (!deploymentId) return false;
  connection(scope.db, deploymentId);
  try {
    return !!(await peek(scope.db, 'admission', turnId, reservationId(turnId), 1000));
  } catch (error) {
    // Only a command still being admitted is known to Go alone. This runs for
    // sends to the legacy engine, which must not depend on the Go service.
    console.error('[agentLoop] prior admission lookup failed', error);
    return false;
  }
}

async function prepare(db: LobeChatDatabase, input: Admission) {
  const { turnId, deploymentId, digest, userId, holdRequested, slotMode } = input;
  const holderId = 'pending_loop_' + randomUUID();
  const handoff: LoopReservation = {
    kind: 'reservation',
    digest,
    userId,
    slotMode,
    holdRequested,
    holderId,
    phase: 'preparing',
  };
  const eventId = reservationId(turnId);
  try {
    if (
      await schedule(
        db,
        'admission',
        { turnId, eventId, handoff, kind: 'admission', userId, occurredAt: Date.now() },
        Date.now() + 120000,
      )
    )
      return { turnId, deploymentId, holderId, handoff };
  } catch (error) {
    if (!(error instanceof ConnectError) || error.code !== Code.AlreadyExists) throw error;
  }
  for (const ms of [10, 20, 40, 80, 160, 320, 640, 1280, 1600]) {
    const current = await peek(db, 'admission', turnId, eventId);
    const h = current?.handoff;
    if (h && (h.kind !== 'reservation' || h.digest !== digest || h.userId !== userId))
      unavailable();
    if (await exists(db, turnId)) return;
    await delay(ms);
  }
  unavailable();
}

async function owns(db: LobeChatDatabase, ticket: Ticket) {
  const event = await peek(db, 'admission', ticket.turnId, reservationId(ticket.turnId));
  const h = event?.handoff;
  if (h?.kind !== 'reservation' || h.holderId !== ticket.holderId) unavailable();
  return h;
}

// Serialize promotion and compensation on the operation ID, including the
// interval before the first insert. An ambiguous commit is resolved from the
// writer's connection before any refund, never from a read replica.
async function compensate(db: LobeChatDatabase, ticket: Ticket, contacted = true, event?: Pending) {
  const { turnId, holderId } = ticket;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${turnId},0))`);
    const inner = tx as unknown as LobeChatDatabase;
    bindRuntime(inner, executionDeployment(db));
    const grant = await owns(inner, ticket);
    const [op] = await inner
      .select({ id: agentOperations.id })
      .from(agentOperations)
      .where(and(eq(agentOperations.id, turnId), hasLoopState(), attachedOperationSource()))
      .for('update');
    if (op) {
      if (event) await retry(db, event, Date.now() + 300000);
      return;
    }
    const { userId } = grant;
    const stored = await records(db, turnId).get<LoopReservation>('handoff', 'reservation');
    const runtime = await connection(db).dispatch.inspect({ turnId });
    if (stored?.data.phase === 'bound' && runtime.found) {
      const { cleanupDetached } = await import('./cleanup');
      const deletion = await peek(inner, 'cleanup', turnId, 'deleted:' + turnId);
      await cleanupDetached(inner, turnId, stored.data, runtime, deletion?.occurredAt);
    } else if (contacted) {
      const refunds: Promise<void>[] = [];
      if (grant.slotMode !== 'exempt')
        refunds.push(releaseAgentRunSlot(userId, holderId), releaseAgentRunSlot(userId, turnId));
      if (grant.holdRequested)
        refunds.push(
          (async () => {
            await rebindAgentRunFee(userId, turnId, holderId);
            await releaseAgentRunFee(userId, holderId);
          })(),
        );
      const failure = (await Promise.allSettled(refunds)).find(
        (result) => result.status === 'rejected',
      );
      if (failure) throw failure.reason;
    }
    // The detached reservation and its dependent jobs are retired in one
    // compare-and-delete. A stale epoch leaves the entire repair job intact.
    await connection(db).execution.retire({ turnId, throughEpoch: runtime.epoch, deleted: true });
  });
}

export async function drainAdmissions(db: LobeChatDatabase, deploymentId: string) {
  connection(db, deploymentId);
  const items = await claim(db, 'admission', 16, 120000);
  for (const event of items) {
    try {
      const grant = event.handoff;
      if (grant?.kind !== 'reservation') throw new Error('Invalid admission');
      await compensate(
        db,
        { deploymentId, turnId: event.turnId, holderId: grant.holderId },
        true,
        event,
      );
    } catch {
      console.warn('[AgentLoop] Reservation cleanup deferred', { turnId: event.turnId });
      await retry(db, event).catch(() => undefined);
    }
  }
  return items.length === 16;
}

export async function freezeSettlement(
  db: LobeChatDatabase,
  turnId: string,
  reason: string,
  durationMs: number,
  parked = false,
) {
  const store = records(db, turnId);
  const old = await store.get<LoopReservation>('handoff', 'reservation');
  if (!old) throw new Error('Missing original reservation');
  await store.write(
    'handoff',
    'reservation',
    { ...old.data, reason, durationMs, parked },
    old.version,
  );
}

export async function markSettled(db: LobeChatDatabase, turnId: string) {
  const item = await peek(db, 'admission', turnId, reservationId(turnId));
  if (item && !(await acknowledge(db, item))) throw new Error('Reservation cleanup in progress');
}

export async function withAdmission<T>(
  db: LobeChatDatabase,
  input: Admission,
  perform: (grant: Grant) => Promise<T>,
) {
  connection(db, input.deploymentId);
  const ticket = (await exists(db, input.turnId)) ? undefined : await prepare(db, input);
  const fee: RunFeeClaim = {},
    slot: RunSlotClaim = {};
  let contacted = false;
  let bound = false;
  let route: string | undefined;
  const identity = (model?: string, provider?: string, agentShare?: AgentShareVisitorIds) =>
    JSON.stringify([model, provider, agentShare]);
  const { turnId, userId } = input;
  const grant: Grant = {
    fresh: !!ticket,
    check: (model, provider, agentShare) => {
      if (!ticket || !contacted || route !== identity(model, provider, agentShare)) unavailable();
    },
    reserve: async (model, provider, agentShare) => {
      if (!ticket || contacted) unavailable();
      await owns(db, ticket);
      if (await exists(db, turnId)) unavailable();
      contacted = true;
      const holderId = ticket.holderId;
      await claimRunSlot(slot, { userId, policy: input.slotMode, holderId });
      await claimRunFee(fee, {
        userId,
        hold: input.holdRequested,
        agentShare,
        model,
        provider,
        holderId,
      });
      await bindRunSlot(slot, userId, turnId);
      await bindRunFee(fee, userId, turnId);
      route = identity(model, provider, agentShare);
    },
    bind: async (tx, branch, startedAt) => {
      if (!ticket || !route || bound) unavailable();
      const h = await owns(tx, ticket);
      await records(tx, turnId).write('handoff', 'reservation', {
        ...h,
        branch,
        phase: 'bound',
        startedAtMs: startedAt.getTime(),
      });
      bound = true;
    },
  };
  let complete = false;
  try {
    const result = await perform(grant);
    complete = true;
    return result;
  } finally {
    if (ticket && !(complete && bound)) {
      // If the DB itself is down, the durable prepare is still discoverable.
      await compensate(db, ticket, contacted).catch(() =>
        console.warn('[AgentLoop] Admission cleanup deferred', { turnId }),
      );
    }
  }
}
