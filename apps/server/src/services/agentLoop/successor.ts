import { create } from '@bufbuild/protobuf';
import type { AgentSenderMetadata } from '@lobechat/types';
import { and, eq, isNull, lt, lte } from 'drizzle-orm';

import {
  acceptInput,
  commandKey,
  commands,
  linkSuccessor,
} from '@/database/models/agentTurn/commands';
import { changeTool } from '@/database/models/agentTurn/toolRequests';
import { TopicModel } from '@/database/models/topic';
import { agentLoopOutbox, agentOperations, messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { branchHead, writeBranch } from '@/database/utils/loopBranch';
import { sourceBinding } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { type Command, CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { isAgentSignalEnabledForUser } from '@/server/services/agentSignal/featureGate';

import { withAdmission } from './admission';
import { negotiate, requireFeatures } from './capabilities';
import { confirmControl, publishCommitted, stage } from './controlReceipt';
import { enqueue } from './delivery';
import { setSignalCapture, storePlan } from './plan';
import { controlFeature } from './protocol';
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
import {
  assertStillAuthorized,
  readPlanBundle,
  readTurn,
  withLockedTurn,
  writeState,
} from './transaction';

/** Record every post-seal input for replay. Only an input requiring more
 * work is a cause for a new turn. The original seal is immutable. */
export async function acceptAfterSeal(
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
  const [entry] = await acceptInput(db, row, {
    command: encode(CommandSchema, input),
    resultOf: input.kind === 'receipt' ? input.action?.proposal?.actionId : undefined,
    agentSender,
    commandId: input.commandId,
    digest,
    kind: input.kind,
    scopeKey: scopeKey(row),
    seq,
    turnId: row.id,
  });
  if (!entry) reused();
  const rejected = input.kind === 'decision' && input.action?.status === 'rejected';
  const next = {
    ...state,
    acceptedSeq: seq,
    pendingCount: rejected ? Math.max(0, state.pendingCount - 1) : state.pendingCount,
  };
  await writeState(turn, next);
  const eventId = rejected ? undefined : await enqueue(db, row.id, next, 'followUp');
  return { eventId, result: { acceptedSeq: seq, duplicate: false, turnId: row.id } };
}

// One wake represents the head of the durable queue. Advance it atomically
// with linkSuccessor. Post-seal commands already enqueue their own wake.
export async function scheduleNextFollowUp({ db, row, state }: LockedTurn) {
  const [queued] = await db
    .select({ seq: commands.seq })
    .from(commands)
    .where(
      and(
        eq(commands.turnId, row.id),
        eq(commands.kind, 'followUp'),
        lte(commands.seq, state.sealedSeq ?? state.acceptedSeq),
        isNull(commands.successorTurnId),
      ),
    )
    .orderBy(commands.seq)
    .limit(1);
  if (queued) await enqueue(db, row.id, state, 'followUp', queued.seq);
}

export async function startSuccessor(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  origin: string,
  seq: number,
) {
  const [source] = await db
    .select({
      command: commands.command,
      digest: commands.digest,
      metadata: agentOperations.metadata,
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
    })
    .from(commands)
    .innerJoin(agentOperations, eq(agentOperations.id, commands.turnId))
    .where(
      and(eq(commands.turnId, origin), eq(commands.seq, seq), isNull(commands.successorTurnId)),
    );
  if (!source) return true;
  const previous = loopState(source, deployment.LOOP_DEPLOYMENT_ID);
  if (!previous || previous.phase !== 'committed' || previous.agentShare) fenced();
  if (previous.pending) return false;
  const cause = decode(CommandSchema, source.command);
  // Old deliveries may still point at a denial. Never reserve an operation.
  if (cause.kind === 'decision' && cause.action?.status !== 'approved') return true;
  const turnId =
    'op_go_' + sha256(JSON.stringify([origin, 'successor', cause.commandId])).slice(0, 32);
  const slotMode = source.workspaceId || previous.slotMode === 'exempt' ? 'exempt' : 'counted';
  return withAdmission(
    db,
    {
      deploymentId: deployment.LOOP_DEPLOYMENT_ID,
      turnId,
      inputKey: commandKey(scopeKey(source), 'start:' + turnId),
      digest: source.digest,
      userId: source.userId,
      slotMode,
      holdRequested: !source.workspaceId && cause.kind === 'followUp',
    },
    async (grant) => {
      // A successor is a distinct operation. Probe before taking the parent
      // lock, leaving previous turns and delivered actions on their own routes.
      const profile = grant.fresh ? await negotiate(deployment) : undefined;
      const candidate = profile?.supported.includes(controlFeature)
        ? await stage(deployment, source, turnId, {
            kind: 'start',
            id: turnId,
            digest: source.digest,
          })
        : undefined;
      if (grant.fresh) {
        const snapshot = await readTurn(db, deployment, origin);
        await assertStillAuthorized(snapshot);
        const { plan } = await readPlanBundle(snapshot);
        await grant.reserve(plan.route?.model, plan.route?.provider);
      }
      const result = await withLockedTurn(db, deployment, origin, async (turn) => {
        const { db: tx, row, state } = turn;
        if (!row.topicId || !row.agentId || state.phase !== 'committed' || !state.branchId)
          return true;
        if (state.pending) return false;
        const [entry] = await tx
          .select({
            command: commands.command,
            agentSender: commands.agentSender,
            digest: commands.digest,
            id: commands.id,
            successor: commands.successorTurnId,
          })
          .from(commands)
          .where(and(eq(commands.turnId, row.id), eq(commands.seq, seq)))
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
        if (!row.threadId && topic.metadata.runningOperation) return false;
        const branch = await branchHead(tx, row, row.topicId, row.threadId, true);
        if (!branch || branch.id !== state.branchId) return true;
        if (branch.activeTurnId) return false;
        const command = decode(CommandSchema, entry.command);
        const causeId = command.commandId;
        if (entry.digest !== source.digest || source.command !== entry.command) fenced();
        const generation = branch.generation + 1;
        const historyRev = branch.historyRev + 1;
        const { plan, sources } = await readPlanBundle(turn);
        if (!profile) fenced();
        const agentSignals =
          !!state.agentSignals && (await isAgentSignalEnabledForUser(tx, row.userId));
        setSignalCapture(plan, profile.supported, agentSignals);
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
        const tailId =
          branch.historyRev === state.historyRev ? state.tailMessageId : branch.tailMessageId;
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
        grant.check(plan.route?.model, plan.route?.provider);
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
          billingAgentId: state.billingAgentId ?? row.agentId,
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
          ...(agentSignals && { agentSignals: true as const }),
          tracePolicy: state.tracePolicy,
          traceSeq: 0,
        };
        await tx.insert(agentOperations).values({
          id: turnId,
          agentId: row.agentId,
          appContext: { ...row.appContext, sourceMessageId, sourceBinding: sourceBinding(row) },
          stepCount: 0,
          llmCalls: 0,
          toolCalls: 0,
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
        if (
          !(await writeBranch(tx, row, row.topicId, row.threadId, branch, {
            ...branch,
            activeTurnId: turnId,
            generation,
            historyRev,
          }))
        )
          fenced();
        await linkSuccessor(tx, entry.id, turnId);
        if (command.kind === 'followUp' && seq < (state.sealedSeq ?? state.acceptedSeq))
          await scheduleNextFollowUp(turn);
        if (command.action?.proposal) {
          await changeTool(
            tx,
            command.action.proposal.actionId,
            { ownerTurn: turnId, updatedAt: startedAt },
            row.id,
          );
          await writeState(turn, { ...state, pendingCount: Math.max(0, state.pendingCount - 1) });
        }
        const [accepted] = await acceptInput(tx, row, {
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
        if (!accepted) reused();
        await storePlan(
          tx,
          turnId,
          state.branchId,
          plan,
          undefined,
          sources && { ...sources, revision: '' },
        );
        if (!row.threadId) {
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
        }
        if (candidate) await confirmControl(tx, turnId, next, candidate);
        await grant.bind(tx, {
          id: branch.id,
          generation,
          workspaceId: row.workspaceId,
          topicId: row.topicId,
          threadId: row.threadId,
        });
        await enqueue(tx, turnId, next, 'start');
        return true;
      });
      await publishCommitted(db, deployment, turnId, candidate?.ref);
      return result;
    },
  );
}
