import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import type { AgentShareVisitorIds } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { rebindAgentRunFee, releaseAgentRunFee } from '@/business/server/agent-run/runFee';
import { agentLoopAdmissions as grants, agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { hasLoopState } from '@/database/utils/operationSource';

import { bindRunFee, claimRunFee, type RunFeeClaim } from '../aiAgent/pipeline/runFee';
import { bindRunSlot, claimRunSlot, type RunSlotClaim } from '../aiAgent/pipeline/runSlot';

type Admission = {
  holdRequested: boolean;
  slotMode: 'enforced' | 'counted' | 'exempt';
  deploymentId: string;
  digest: string;
  userId: string;
  turnId: string;
};
type Ticket = Pick<Admission, 'deploymentId' | 'turnId'> & { holderId: string };
type Grant = {
  fresh: boolean;
  reserve: (
    tx: LobeChatDatabase,
    model?: string,
    provider?: string,
    agentShare?: AgentShareVisitorIds,
  ) => Promise<void>;
  bind: (tx: LobeChatDatabase) => Promise<void>;
};

function unavailable(): never {
  throw new TRPCError({
    code: 'CONFLICT',
    message: 'This command is being admitted or reconciled.',
  });
}

const pending = () => inArray(grants.phase, ['preparing', 'needs_review']);
const matches = ({ turnId, holderId, deploymentId }: Ticket) =>
  and(
    eq(grants.turnId, turnId),
    eq(grants.holderId, holderId),
    eq(grants.deploymentId, deploymentId),
    pending(),
  );

/** A prepare record is committed before contacting another store. Its
 * opaque holder survives a host crash. The main transaction locks the row
 * from the first reservation until the operation and binding are visible. */
async function prepare(db: LobeChatDatabase, input: Admission) {
  const holderId = 'pending_loop_' + randomUUID();
  const value = {
    ...input,
    holderId,
    phase: 'preparing' as const,
    retryAt: new Date(Date.now() + 120_000),
  };
  const [prepared] = await db
    .insert(grants)
    .values(value)
    .onConflictDoUpdate({
      target: grants.turnId,
      set: { ...value, retries: 0, lastError: null, updatedAt: new Date() },
      setWhere: and(
        eq(grants.phase, 'released'),
        eq(grants.deploymentId, input.deploymentId),
        eq(grants.userId, input.userId),
      ),
    })
    .returning({ turnId: grants.turnId });
  if (prepared) return { turnId: input.turnId, deploymentId: input.deploymentId, holderId };
  // A concurrent retry can reach this point while the first process checks
  // worker capabilities, before it takes the topic lock. Wait outside the
  // transaction for its receipt, never acquiring a second reservation.
  for (const backoff of [20, 40, 80, 160, 320, 640, 1280, 1600]) {
    const [prior] = await db
      .select({ phase: grants.phase, digest: grants.digest })
      .from(grants)
      .where(
        and(
          eq(grants.turnId, input.turnId),
          eq(grants.deploymentId, input.deploymentId),
          eq(grants.userId, input.userId),
        ),
      );
    if (!prior || prior.digest !== input.digest || prior.phase !== 'preparing') break;
    await delay(backoff);
  }
}

/** A failed Bind can lose its acknowledgement after the external rename.
 * Move a possibly-bound fee back before releasing the provisional key. This
 * leaves the deterministic operation key free for a genuine admission retry.
 * Never unwind a committed turn, including after a lost Postgres response. */
async function compensate(db: LobeChatDatabase, ticket: Ticket, contacted = true) {
  await db.transaction(async (tx) => {
    const [grant] = await tx
      .select({
        hold: grants.holdRequested,
        slotMode: grants.slotMode,
        userId: grants.userId,
      })
      .from(grants)
      .where(matches(ticket))
      .for('update');
    if (!grant) return;
    const { turnId, holderId } = ticket;
    const { userId } = grant;
    const [committed] = await tx
      .select({ id: agentOperations.id })
      .from(agentOperations)
      // A host may have reserved an idle operation before admission. Only
      // the committed loop metadata proves that the hold was bound.
      .where(and(eq(agentOperations.id, turnId), hasLoopState()));
    if (committed) {
      await tx.update(grants).set({ phase: 'bound', updatedAt: new Date() }).where(matches(ticket));
      return;
    }
    if (contacted) {
      const refunds: Promise<void>[] = [];
      if (grant.slotMode !== 'exempt')
        refunds.push(releaseAgentRunSlot(userId, holderId), releaseAgentRunSlot(userId, turnId));
      if (grant.hold)
        refunds.push(
          (async () => {
            await rebindAgentRunFee(userId, turnId, holderId);
            await releaseAgentRunFee(userId, holderId);
          })(),
        );
      const results = await Promise.allSettled(refunds);
      if (results.some((item) => item.status === 'rejected')) {
        await tx
          .update(grants)
          .set({
            lastError: 'RELEASE_FAILED',
            phase: 'needs_review',
            updatedAt: new Date(),
            retryAt: sql`now()+interval '1 second' * least(600,15*power(2,least(${grants.retries},6)))`,
            retries: sql`${grants.retries}+1`,
          })
          .where(matches(ticket));
        return;
      }
    }
    await tx
      .update(grants)
      .set({ phase: 'released', lastError: null, updatedAt: new Date() })
      .where(matches(ticket));
  });
}

export async function drainAdmissions(db: LobeChatDatabase, deploymentId: string) {
  const candidates = await db
    .select({ deploymentId: grants.deploymentId, holderId: grants.holderId, turnId: grants.turnId })
    .from(grants)
    .where(and(eq(grants.deploymentId, deploymentId), pending(), lte(grants.retryAt, new Date())))
    .orderBy(grants.retryAt)
    .limit(16);
  for (const ticket of candidates) await compensate(db, ticket);
}

export async function markSettled(db: LobeChatDatabase, turnId: string) {
  await db
    .update(grants)
    .set({ phase: 'settled', updatedAt: new Date() })
    .where(and(eq(grants.turnId, turnId), eq(grants.phase, 'bound')));
}

export async function withAdmission<T>(
  db: LobeChatDatabase,
  input: Admission,
  perform: (grant: Grant) => Promise<T>,
) {
  const ticket = await prepare(db, input);
  const fee: RunFeeClaim = {},
    slot: RunSlotClaim = {};
  let contacted = false;
  let bound = false;
  const { turnId, userId } = input;
  const grant: Grant = {
    fresh: !!ticket,
    reserve: async (tx, model, provider, agentShare) => {
      if (!ticket || contacted) unavailable();
      const [locked] = await tx
        .select({ id: grants.turnId })
        .from(grants)
        .where(matches(ticket))
        .for('update');
      if (!locked) unavailable();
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
    },
    bind: async (tx) => {
      if (!ticket || !contacted || bound) unavailable();
      await bindRunSlot(slot, userId, turnId);
      await bindRunFee(fee, userId, turnId);
      const [owned] = await tx
        .update(grants)
        .set({ phase: 'bound', updatedAt: new Date() })
        .where(matches(ticket))
        .returning({ id: grants.turnId });
      if (!owned) unavailable();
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
