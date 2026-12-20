import { create } from '@bufbuild/protobuf';
import type { AgentSenderMetadata } from '@lobechat/types';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';

import { TopicModel } from '@/database/models/topic';
import {
  agentLoopActions,
  agentLoopBranches,
  agentLoopInbox,
  agentLoopOutbox,
  agentLoopPlans,
  agentOperations,
  messages,
  topics,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { type Command, CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { withAdmission } from './admission';
import { negotiate, requireFeatures } from './capabilities';
import { enqueue } from './delivery';
import { storePlan } from './plan';
import {
  decode,
  encode,
  fenced,
  type LockedTurn,
  type LoopState,
  loopState,
  reused,
  scopeKey,
  sha256,
} from './state';
import { assertStillAuthorized, readPlanBundle, withLockedTurn, writeState } from './transaction';

/** Follow-ups and decisions arriving after the seal never change its revision.
 * Their durable command is also the unique cause for the next turn. */
export async function queueSuccessor(
  turn: LockedTurn,
  input: Command,
  digest: string,
  agentSender?: AgentSenderMetadata,
) {
  const { db, row, state } = turn;
  if (state.phase !== 'committed' || !state.branchId) fenced();
  const seq = state.acceptedSeq + 1;
  input.seq = BigInt(seq);
  input.acceptedAtMs = BigInt(Date.now());
  const [entry] = await db
    .insert(agentLoopInbox)
    .values({
      command: encode(CommandSchema, input),
      agentSender,
      commandId: input.commandId,
      digest,
      kind: input.kind,
      scopeKey: scopeKey(row),
      seq,
      turnId: row.id,
    })
    .onConflictDoNothing()
    .returning({ id: agentLoopInbox.id });
  if (!entry) reused();
  const next = { ...state, acceptedSeq: seq };
  await writeState(turn, next);
  const eventId = await enqueue(db, row.id, next, 'followUp');
  return { eventId, result: { acceptedSeq: seq, duplicate: false, turnId: row.id } };
}

export async function scheduleFollowUps({ db, row, state }: LockedTurn) {
  const queued = await db
    .select({ seq: agentLoopInbox.seq })
    .from(agentLoopInbox)
    .where(
      and(
        eq(agentLoopInbox.turnId, row.id),
        eq(agentLoopInbox.kind, 'followUp'),
        isNull(agentLoopInbox.successorTurnId),
      ),
    )
    .orderBy(agentLoopInbox.seq);
  for (const { seq } of queued) await enqueue(db, row.id, state, 'followUp', seq);
}

export async function startSuccessor(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  origin: string,
  seq: number,
) {
  const [source] = await db
    .select({
      command: agentLoopInbox.command,
      digest: agentLoopInbox.digest,
      metadata: agentOperations.metadata,
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
    })
    .from(agentLoopInbox)
    .innerJoin(agentOperations, eq(agentOperations.id, agentLoopInbox.turnId))
    .where(
      and(
        eq(agentLoopInbox.turnId, origin),
        eq(agentLoopInbox.seq, seq),
        isNull(agentLoopInbox.successorTurnId),
      ),
    );
  if (!source) return true;
  const previous = loopState(source, deployment.LOOP_DEPLOYMENT_ID);
  if (!previous || previous.phase !== 'committed' || previous.agentShare) fenced();
  if (previous.pending) return false;
  const cause = decode(CommandSchema, source.command);
  const turnId =
    'op_go_' + sha256(JSON.stringify([origin, 'successor', cause.commandId])).slice(0, 32);
  const slotMode = source.workspaceId || previous.slotMode === 'exempt' ? 'exempt' : 'counted';
  return withAdmission(
    db,
    {
      deploymentId: deployment.LOOP_DEPLOYMENT_ID,
      turnId,
      digest: source.digest,
      userId: source.userId,
      slotMode,
      holdRequested: !source.workspaceId && cause.kind === 'followUp',
    },
    async (grant) => {
      // A successor is a distinct operation. Probe before taking the parent
      // lock, leaving previous turns and delivered actions on their own routes.
      const profile = grant.fresh ? await negotiate(deployment) : undefined;
      return withLockedTurn(db, deployment, origin, async (turn) => {
        const { db: tx, row, state } = turn;
        if (!row.topicId || !row.agentId || state.phase !== 'committed' || !state.branchId)
          return true;
        if (state.pending) return false;
        const [entry] = await tx
          .select({
            command: agentLoopInbox.command,
            agentSender: agentLoopInbox.agentSender,
            digest: agentLoopInbox.digest,
            id: agentLoopInbox.id,
            successor: agentLoopInbox.successorTurnId,
          })
          .from(agentLoopInbox)
          .where(and(eq(agentLoopInbox.turnId, row.id), eq(agentLoopInbox.seq, seq)))
          .for('update');
        if (!entry || entry.successor) return true;
        const [ahead] = await tx
          .select({ id: agentLoopOutbox.id })
          .from(agentLoopOutbox)
          .where(
            and(
              eq(agentLoopOutbox.turnId, row.id),
              eq(agentLoopOutbox.kind, 'followUp'),
              isNull(agentLoopOutbox.ackAt),
              lt(agentLoopOutbox.acceptedSeq, seq),
            ),
          )
          .limit(1);
        if (ahead) return false;
        await assertStillAuthorized(turn);
        const [topic] = await tx
          .select({ metadata: topics.metadata })
          .from(topics)
          .where(and(eq(topics.id, row.topicId), notTrashed(topics.isDeleted)))
          .for('update');
        if (!topic || topic.metadata?.harness !== 'go-v1') return true;
        if (topic.metadata.runningOperation) return false;
        const [branch] = await tx
          .select({
            active: agentLoopBranches.activeTurnId,
            generation: agentLoopBranches.generation,
            rev: agentLoopBranches.historyRev,
          })
          .from(agentLoopBranches)
          .where(eq(agentLoopBranches.id, state.branchId))
          .for('update');
        if (!branch) return true;
        if (branch.active) return false;
        const command = decode(CommandSchema, entry.command);
        const causeId = command.commandId;
        if (entry.digest !== source.digest || source.command !== entry.command) fenced();
        const generation = branch.generation + 1;
        const historyRev = branch.rev + 1;
        const { plan, sources } = await readPlanBundle(turn);
        if (!profile) fenced();
        requireFeatures(profile.supported, plan.features);
        plan.gateway = profile.gateway;
        plan.causeId = causeId;
        plan.generation = BigInt(generation);
        if (plan.budget) plan.budget.deadlineMs = BigInt(Date.now() + 24 * 60 * 60 * 1000);
        const scope = {
          agentId: row.agentId,
          groupId: row.chatGroupId,
          threadId: row.threadId,
          topicId: row.topicId,
          userId: row.userId,
          workspaceId: row.workspaceId,
        };
        let tailId = state.tailMessageId;
        if (branch.rev !== state.historyRev) {
          const [head] = await tx
            .select({ id: sql<string>`${agentOperations.metadata}->'loop'->>'tailMessageId'` })
            .from(agentLoopPlans)
            .innerJoin(agentOperations, eq(agentOperations.id, agentLoopPlans.turnId))
            .where(
              and(
                eq(agentLoopPlans.branchId, state.branchId),
                sql`${agentOperations.metadata}->'loop'->>'phase'='committed'`,
                sql`${agentOperations.metadata}->'loop'->>'historyRev'=${String(branch.rev)}`,
              ),
            )
            .limit(1);
          tailId = head?.id;
        }
        if (!tailId) fenced();
        const [tail] = await tx
          .select({ id: messages.id, createdAt: messages.createdAt })
          .from(messages)
          .where(
            and(
              eq(messages.id, tailId),
              eq(messages.topicId, row.topicId),
              row.threadId ? eq(messages.threadId, row.threadId) : isNull(messages.threadId),
              row.workspaceId
                ? eq(messages.workspaceId, row.workspaceId)
                : and(eq(messages.userId, row.userId), isNull(messages.workspaceId)),
              notTrashed(messages.isDeleted),
            ),
          )
          .limit(1);
        if (!tail) fenced();
        await grant.reserve(tx, plan.route?.model, plan.route?.provider);
        const startedAt = new Date(Math.max(Date.now(), tail.createdAt.getTime() + 1));
        let sourceMessageId = tail.id;
        if (command.kind === 'followUp') {
          const [user] = await tx
            .insert(messages)
            .values({
              ...scope,
              id: command.messageId || undefined,
              parentId: sourceMessageId,
              role: 'user',
              content: command.text,
              metadata: entry.agentSender ? { agentSender: entry.agentSender } : undefined,
              createdAt: startedAt,
            })
            .returning({ id: messages.id });
          sourceMessageId = user.id;
        }
        const [assistant] = await tx
          .insert(messages)
          .values({
            ...scope,
            role: 'assistant',
            metadata: { operationId: turnId },
            parentId: sourceMessageId,
            content: '...',
            createdAt: new Date(startedAt.getTime() + 1),
            model: plan.route?.model,
            provider: plan.route?.provider,
          })
          .returning({ id: messages.id });
        const next: LoopState = {
          gatewayRouteVersion: Number(profile.gateway.agentRouteVersion),
          slotMode,
          slotRenewedAtMs: slotMode === 'exempt' ? undefined : startedAt.getTime(),
          trigger: state.trigger,
          acceptedSeq: 1,
          assistantMessageId: assistant.id,
          branchId: state.branchId,
          causeId,
          commandDigest: entry.digest,
          deploymentId: state.deploymentId,
          epoch: 0,
          generation,
          historyCount: state.historyCount,
          historyRev,
          // Capture the originating approval before moving its mutable owner.
          originActionId:
            command.kind === 'decision' && command.action?.status === 'approved'
              ? command.action.proposal?.actionId
              : undefined,
          pending: true,
          pendingCount: command.action ? 1 : 0,
          phase: 'queued',
          tracePolicy: state.tracePolicy,
          traceSeq: 0,
        };
        await tx.insert(agentOperations).values({
          id: turnId,
          agentId: row.agentId,
          appContext: { ...row.appContext, sourceMessageId },
          chatGroupId: row.chatGroupId,
          metadata: { loop: next },
          model: plan.route?.model,
          provider: plan.route?.provider,
          startedAt,
          trigger: state.trigger,
          status: 'idle',
          threadId: row.threadId,
          topicId: row.topicId,
          userId: row.userId,
          workspaceId: row.workspaceId,
        });
        await storePlan(
          tx,
          turnId,
          state.branchId,
          plan,
          undefined,
          sources && { ...sources, revision: '' },
        );
        await tx
          .update(agentLoopBranches)
          .set({ activeTurnId: turnId, generation, historyRev, updatedAt: startedAt })
          .where(eq(agentLoopBranches.id, state.branchId));
        await tx
          .update(agentLoopInbox)
          .set({ successorTurnId: turnId })
          .where(eq(agentLoopInbox.id, entry.id));
        if (command.action?.proposal) {
          const [moved] = await tx
            .update(agentLoopActions)
            .set({ ownerTurn: turnId, updatedAt: startedAt })
            .where(
              and(
                eq(agentLoopActions.id, command.action.proposal.actionId),
                eq(agentLoopActions.ownerTurn, row.id),
              ),
            )
            .returning({ id: agentLoopActions.id });
          if (!moved) fenced();
          await writeState(turn, { ...state, pendingCount: Math.max(0, state.pendingCount - 1) });
        }
        await tx.insert(agentLoopInbox).values({
          turnId,
          scopeKey: scopeKey(row),
          commandId: 'start:' + turnId,
          seq: 1,
          kind: 'start',
          digest: entry.digest,
          command: encode(
            CommandSchema,
            create(CommandSchema, {
              seq: 1n,
              commandId: 'start:' + turnId,
              kind: 'start',
              actorId: command.actorId,
              messageId: sourceMessageId,
              acceptedAtMs: BigInt(startedAt.getTime()),
            }),
          ),
        });
        const [saved] = await new TopicModel(
          tx,
          row.userId,
          row.workspaceId ?? undefined,
        ).updateMetadata(
          row.topicId,
          {
            harness: 'go-v1',
            runningOperation: {
              assistantMessageId: assistant.id,
              engine: 'go-v1',
              generation,
              operationId: turnId,
              turnId,
              startedAt: startedAt.toISOString(),
            },
          },
          { status: 'running' },
        );
        if (!saved) fenced();
        await grant.bind(tx);
        await enqueue(tx, turnId, next, 'start');
        return true;
      });
    },
  );
}
