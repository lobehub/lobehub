import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import type { AgentShareVisitorIds, LoopReservation } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq, inArray, isNull, lte, sql } from 'drizzle-orm';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { rebindAgentRunFee, releaseAgentRunFee } from '@/business/server/agent-run/runFee';
import { commandKey, commands } from '@/database/models/agentTurn/commands';
import { agentLoopOutbox as grants, agentOperations, dueQueue } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { hasLoopState } from '@/database/utils/operationSource';

import { bindRunFee, claimRunFee, type RunFeeClaim } from '../aiAgent/pipeline/runFee';
import { bindRunSlot, claimRunSlot, type RunSlotClaim } from '../aiAgent/pipeline/runSlot';
import { hostTurnId } from './identity';
import { type Scope, scopeKey } from './state';

type Admission = {
  inputKey: string;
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
  check: (model?: string, provider?: string, agentShare?: AgentShareVisitorIds) => void;
  reserve: (model?: string, provider?: string, agentShare?: AgentShareVisitorIds) => Promise<void>;
  bind: (tx: LobeChatDatabase, branch: NonNullable<LoopReservation['branch']>) => Promise<void>;
};

function unavailable(): never {
  throw new TRPCError({
    code: 'CONFLICT',
    message: 'This command is being admitted or reconciled.',
  });
}

const phase = sql<LoopReservation['phase']>`${grants.handoff}->>'phase'`;
const actor = sql<string>`${grants.handoff}->>'userId'`;
const holder = sql<string>`${grants.handoff}->>'holderId'`;
const pending = () =>
  and(
    eq(grants.kind, 'admission'),
    isNull(grants.ackAt),
    inArray(phase, ['preparing', 'needs_review']),
  );
const matches = ({ turnId, holderId, deploymentId }: Ticket) =>
  and(
    eq(grants.turnId, turnId),
    eq(holder, holderId),
    eq(grants.deploymentId, deploymentId),
    pending(),
  );
const decision = (next: LoopReservation['phase'], error?: string) =>
  sql`${grants.handoff} || ${JSON.stringify({ phase: next, lastError: error ?? null })}::jsonb`;
const bindReservation = (branch?: LoopReservation['branch']) => ({
  handoff: sql`${decision('bound')} || ${JSON.stringify({ branch })}::jsonb`,
  nextAt: sql`now()+interval '2 minutes'`,
});

// A new-topic retry can arrive after the Agent default has changed. Look
// only for a binding here. The normal locked path must reauthorize the
// original actor, visitor, topic, deployment and payload before returning it.
export async function hasPriorAdmission(
  scope: Scope & { db: LobeChatDatabase },
  commandId: string,
  deploymentId?: string,
) {
  const { db } = scope;
  const key = commandKey(scopeKey(scope), commandId);
  const receipts = db
    .select({ id: commands.turnId })
    .from(commands)
    .where(eq(commands.id, key))
    .unionAll(
      db
        .select({ id: agentOperations.id })
        .from(agentOperations)
        .where(and(eq(agentOperations.id, hostTurnId(scope, commandId)), hasLoopState())),
    );
  if (deploymentId)
    receipts.unionAll(
      db
        .select({ id: grants.turnId })
        .from(grants)
        .where(
          and(
            eq(grants.deploymentId, deploymentId),
            eq(grants.eventId, 'admit:' + key),
            eq(grants.kind, 'admission'),
            isNull(grants.ackAt),
          ),
        ),
    );
  return (await receipts).length > 0;
}

/** A recoverable release intent exists before contacting either external
 * reservation service. Its row lock fences compensation against promotion. */
async function prepare(db: LobeChatDatabase, input: Admission) {
  const holderId = 'pending_loop_' + randomUUID();
  const { turnId, deploymentId, inputKey, ...details } = input;
  const handoff: LoopReservation = {
    ...details,
    kind: 'reservation',
    holderId,
    phase: 'preparing',
    lastError: null,
  };
  const nextAt = sql`now()+interval '2 minutes'`;
  // The operation ID includes the actor, the workspace command key does
  // not. Competing members must not both provision a worker or fee hold.
  const eventId = 'admit:' + inputKey;
  const [prepared] = await db
    .insert(grants)
    .values({
      kind: 'admission',
      turnId,
      deploymentId,
      eventId,
      handoff,
      nextAt,
      generation: 0,
      acceptedSeq: 0,
    })
    .onConflictDoUpdate({
      target: [grants.deploymentId, grants.eventId],
      set: { handoff, nextAt, attempts: 0, ackAt: null, createdAt: sql`now()` },
      setWhere: and(
        eq(grants.kind, 'admission'),
        eq(grants.turnId, turnId),
        eq(phase, 'released'),
        eq(actor, input.userId),
      ),
    })
    .returning({ turnId: grants.turnId });
  if (prepared) return { turnId, deploymentId, holderId };
  for (const backoff of [20, 40, 80, 160, 320, 640, 1280, 1600]) {
    const [prior] = await db
      .select({ phase, digest: sql<string>`${grants.handoff}->>'digest'` })
      .from(grants)
      .where(
        and(
          eq(grants.eventId, eventId),
          eq(grants.deploymentId, deploymentId),
          eq(actor, input.userId),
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
        hold: sql<boolean>`(${grants.handoff}->>'holdRequested')::boolean`,
        slotMode: sql<string>`${grants.handoff}->>'slotMode'`,
        userId: actor,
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
      // A bound ticket already has its immutable admission generation.
      // Never replace it with the (possibly advanced) lease generation.
      await tx.update(grants).set(bindReservation()).where(matches(ticket));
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
            handoff: decision('needs_review', 'RELEASE_FAILED'),
            nextAt: sql`now()+interval '1 second' * least(600,15*power(2,least(${grants.attempts},6)))`,
            attempts: sql`${grants.attempts}+1`,
          })
          .where(matches(ticket));
        return;
      }
    }
    await tx
      .update(grants)
      .set({ handoff: decision('released'), ackAt: sql`now()` })
      .where(matches(ticket));
  });
}

export async function drainAdmissions(db: LobeChatDatabase, deploymentId: string) {
  const candidates = await db
    .select({ deploymentId: grants.deploymentId, holderId: holder, turnId: grants.turnId })
    .from(grants)
    .where(
      and(
        eq(grants.deploymentId, deploymentId),
        eq(dueQueue(grants), 'admission'),
        pending(),
        lte(grants.nextAt, sql`now()`),
      ),
    )
    .orderBy(grants.nextAt)
    .limit(16);
  for (const ticket of candidates) await compensate(db, ticket);
  return candidates.length === 16;
}

export async function freezeSettlement(
  db: LobeChatDatabase,
  turnId: string,
  reason: string,
  durationMs: number,
  parked = false,
) {
  await db
    .update(grants)
    .set({
      handoff: sql`${grants.handoff} || ${JSON.stringify({ reason, durationMs })}::jsonb`,
      nextAt: parked ? sql`now()+interval '5 minutes'` : sql`now()`,
    })
    .where(
      and(
        eq(grants.turnId, turnId),
        eq(grants.kind, 'admission'),
        eq(phase, 'bound'),
        sql`not jsonb_exists(${grants.handoff},'detachedAt')`,
        isNull(grants.ackAt),
      ),
    );
}

export async function markSettled(db: LobeChatDatabase, turnId: string) {
  await db
    .update(grants)
    .set({ handoff: null, ackAt: sql`now()` })
    .where(
      and(
        eq(grants.turnId, turnId),
        eq(grants.kind, 'admission'),
        eq(phase, 'bound'),
        isNull(grants.ackAt),
      ),
    );
}

export async function withAdmission<T>(
  db: LobeChatDatabase,
  input: Admission,
  perform: (grant: Grant) => Promise<T>,
) {
  // Consult the durable input after the short-lived delivery is retired.
  // Never join a command belonging to another turn, even under a different
  // gateway deployment. The PK remains the final arbiter at commit.
  const prior = await db
    .select({ id: agentOperations.id })
    .from(agentOperations)
    .where(and(eq(agentOperations.id, input.turnId), hasLoopState()))
    .unionAll(
      db.select({ id: commands.turnId }).from(commands).where(eq(commands.id, input.inputKey)),
    );
  if (prior.some((item) => item.id !== input.turnId)) unavailable();
  const ticket = prior.length ? undefined : await prepare(db, input);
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
    // Lock only this provisional ticket. A slow external hold must never
    // pin an operation, branch or topic, or be refunded concurrently.
    reserve: async (model, provider, agentShare) =>
      db.transaction(async (tx) => {
        if (!ticket || contacted) unavailable();
        const [locked] = await tx
          .select({ id: grants.turnId })
          .from(grants)
          .where(matches(ticket))
          .for('update');
        if (!locked) unavailable();
        const [committed] = await tx
          .select({ id: agentOperations.id })
          .from(agentOperations)
          .where(and(eq(agentOperations.id, turnId), hasLoopState()));
        if (committed) unavailable();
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
        await tx
          .update(grants)
          .set({ nextAt: sql`now()+interval '2 minutes'` })
          .where(matches(ticket));
      }),
    bind: async (tx, branch) => {
      if (!ticket || !route || bound) unavailable();
      const [owned] = await tx
        .update(grants)
        .set(bindReservation(branch))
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
