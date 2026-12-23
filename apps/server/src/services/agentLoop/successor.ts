import { create } from '@bufbuild/protobuf';
import type {
  AgentInterventionFormAnswers,
  AgentInterventionResolutionAction,
  LoopActionDecision,
  LoopCommandResult,
} from '@lobechat/types';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { resolveReview } from '@/database/models/agentTurn/approvals';
import { toolCardId } from '@/database/models/agentTurn/messageLinks';
import { TopicModel } from '@/database/models/topic';
import {
  agentInterventionResolutions as resolutions,
  agentInterventions,
  agentOperations,
  messages,
  topics,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { type BranchHead, branchHead, writeBranch } from '@/database/utils/loopBranch';
import { sourceBinding } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { isAgentSignalEnabledForUser } from '@/server/services/agentSignal/featureGate';

import { assertPending, expireAction, validateDecision } from './actions';
import { asAction, lockAction, type StoredAction } from './actionState';
import { type Grant, withAdmission } from './admission';
import { ConversationBusy } from './admissionError';
import { inheritApprovalPreference } from './approvalPreference';
import { negotiate, requireFeatures } from './capabilities';
import { cancelDeadline, scheduleDeadlines } from './deadlines';
import { startTurn } from './delivery';
import { bindEpoch, bindRuntime, records, transact } from './execution';
import { changeTool, copyTransferredTool } from './execution/toolRequests';
import { FileVersionBatch } from './fileVersion';
import { operationModelConfig } from './frozenContext';
import { correctCall } from './history';
import { appendCommand, scheduleCommand } from './inbox';
import { setSignalCapture, storePlan } from './plan';
import { refreshedPlan } from './sourceRefresh';
import {
  decode,
  encode,
  fenced,
  type LockedTurn,
  type LoopState,
  operationLink,
  reused,
  revoked,
  sha256,
} from './state';
import { closeToolCard } from './toolCard';
import { notices } from './toolNotices';
import { setTraceDestination } from './traceDestination';
import { assertStillAuthorized, readPlanBundle, readTurn, writeState } from './transaction';

type Reservation = {
  profile: Awaited<ReturnType<typeof negotiate>>;
  grant: Grant;
  turnId: string;
  slotMode: 'exempt' | 'counted';
};
/** What a share visitor can add to a decision, as in the previous engine. The
 * creator's API takes neither. */
export type VisitorDecision = LoopActionDecision & {
  /** The result itself, for a call that asks the person something. */
  answer?: { content: string; skipped?: boolean; state?: Record<string, unknown> };
  /** Arguments corrected before the approval. */
  argumentsJson?: string;
};
type Decision = {
  actionId: string;
  actorId: string;
  digest: string;
  commandId: string;
  version: number;
  owner: string;
  origin: string;
  approved: boolean;
  answer?: VisitorDecision['answer'];
  arguments?: string;
  resourceVersion?: string;
  text?: string;
  resolutionId: string;
  seq: number;
  successor: boolean;
};
type Accepted = { eventId?: string; result: LoopCommandResult };
class ReserveSuccessor extends Error {}
class ReadFileVersions extends Error {}
const withArguments = (wire: string, argumentsJson: string) => {
  const proposal = decode(ProposalSchema, wire);
  if (!proposal.call) fenced();
  proposal.call.argumentsJson = argumentsJson;
  proposal.argsDigest = Buffer.from(sha256(argumentsJson), 'hex');
  return proposal;
};
/** The previous engine's wording. The reason alone would read as a tool result. */
const decisionContent = ({
  answer,
  approved,
  text: reason,
}: Pick<Decision, 'answer' | 'approved' | 'text'>) => {
  if (approved) return;
  if (answer) return answer.content;
  const text = reason?.trim();
  return text
    ? `User reject this tool calling with reason: ${text}`
    : 'User reject this tool calling without reason';
};

/** The entry that the review ledger keeps for this decision. */
const reviewAction = ({
  answer,
  argumentsJson,
  decision,
  text,
}: VisitorDecision): AgentInterventionResolutionAction => {
  if (answer)
    return answer.skipped
      ? { type: 'skip_interaction' }
      : {
          type: 'submit_answers',
          answers: answer.state?.askUserAnswers as AgentInterventionFormAnswers,
        };
  return decision === 'approve'
    ? {
        type: 'approve',
        ...(argumentsJson !== undefined && { editedArguments: JSON.parse(argumentsJson) }),
      }
    : { type: 'reject_continue', reason: text };
};

async function createSuccessor(
  turn: LockedTurn,
  branch: BranchHead,
  action: StoredAction,
  digest: string,
  causeId: string,
  reservation: Reservation,
) {
  const { db: tx, row, state } = turn;
  if (
    !row.topicId ||
    !row.agentId ||
    !state.branchId ||
    state.agentShare ||
    state.child ||
    state.external
  )
    revoked();
  const { profile, grant, turnId, slotMode } = reservation;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${turnId},0))`);
  const generation = branch.generation + 1;
  const historyRev = branch.historyRev + 1;
  const { plan, sources } = await readPlanBundle(turn);
  if (!profile) fenced();
  const agentSignals = !!state.agentSignals && (await isAgentSignalEnabledForUser(tx, row.userId));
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
  const tailId = branch.tailMessageId;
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
  const sourceMessageId = tail.id;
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
    commandDigest: digest,
    deploymentId: state.deploymentId,
    epoch: 0,
    generation,
    historyCount: state.historyCount,
    historyRev,
    originActionId: action.id,
    activeAssistantId: assistant.id,
    originalMessageId: sourceMessageId,
    placeholderIteration: 1,
    traceRef: setTraceDestination(plan, row, turnId, startedAt),
    pending: true,
    pendingCount: 1,
    phase: 'queued',
    ...(agentSignals && { agentSignals: true as const }),
    tracePolicy: state.tracePolicy,
    traceSeq: 0,
  };
  bindEpoch(tx, turnId, 0, {});
  await tx.insert(agentOperations).values({
    id: turnId,
    agentId: row.agentId,
    appContext: { ...row.appContext, sourceMessageId, sourceBinding: sourceBinding(row) },
    stepCount: 0,
    llmCalls: 0,
    toolCalls: 0,
    chatGroupId: row.chatGroupId,
    metadata: { loop: operationLink(next) },
    modelRuntimeConfig:
      plan.route && operationModelConfig(plan, plan.route.model, plan.route.provider),
    model: plan.route?.model,
    provider: plan.route?.provider,
    startedAt,
    trigger: state.trigger,
    status: 'running',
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
  await grant.bind(
    tx,
    {
      id: branch.id,
      generation,
      workspaceId: row.workspaceId,
      topicId: row.topicId,
      threadId: row.threadId,
    },
    startedAt,
  );

  await records(tx, turnId).write('head', 'state', next);
  return turnId;
}

const decisionData = sql<Decision | null>`${messages.metadata}->'loopDecision'`;
const resolutionCard = and(
  eq(messages.id, resolutions.batchId),
  eq(messages.role, 'tool'),
  sql`${decisionData}->>'resolutionId'=${resolutions.id}::text`,
);
const pending = and(
  eq(resolutions.source, 'go-v1'),
  isNull(resolutions.producerAckAt),
  eq(resolutions.status, 'published'),
);

async function priorDecision(
  db: LobeChatDatabase,
  origin: string,
  actionId: string,
  digest: string,
): Promise<Accepted | undefined> {
  const [prior] = await db
    .select({ receipt: decisionData })
    .from(messages)
    .where(
      and(
        eq(messages.id, toolCardId(actionId)),
        eq(messages.role, 'tool'),
        notTrashed(messages.isDeleted),
      ),
    );
  const d = prior?.receipt;
  if (!d) return;
  if (d.digest !== digest || d.origin !== origin || d.actionId !== actionId) reused();
  return {
    eventId: d.resolutionId,
    result: { turnId: d.owner, acceptedSeq: d.seq, duplicate: true },
  };
}

/** Whether the answer that made this call is on the path ending at `head`. A
 * regenerated answer shares its topic, thread and branch, but not this path. */
async function inConversation(db: LobeChatDatabase, head: string, actionId: string) {
  const [found] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.id, head),
        sql`exists (with recursive proposer(id,parent_id,role) as (
            select m.id,m.parent_id,m.role from messages m where m.id=${toolCardId(actionId)}
            union select m.id,m.parent_id,m.role from messages m
              join proposer on m.id=proposer.parent_id where proposer.role='tool'
          ), path(id,parent_id) as (
            select m.id,m.parent_id from messages m where m.id=${head}
            union select m.id,m.parent_id from messages m join path on m.id=path.parent_id
          ) select 1 from path join proposer on path.id=proposer.id where proposer.role<>'tool')`,
      ),
    );
  return !!found;
}

/** Check that an approved call can still run where it is about to run. If it
 * cannot, close this call with the reason and leave the receiver alone. */
async function obsolete(
  turn: LockedTurn,
  action: StoredAction,
  receiver?: LockedTurn,
  head?: string | null,
) {
  const close = async (notice: string) => {
    await expireAction(turn, [action.id], { mode: 'all', notice });
    return true;
  };
  if (head && !(await inConversation(turn.db, head, action.id))) return close(notices.replaced);
  if (turn.state.external) return false;
  // Applying a changed permission closes the calls it affects.
  await refreshedPlan(turn);
  if ((await lockAction(turn, action.id)).status !== 'pending') return true;
  if (!receiver || receiver === turn) return false;
  const { plan } = await refreshedPlan(receiver);
  const proposal = decode(ProposalSchema, action.proposal);
  const available = plan.tools.some(
    (tool) =>
      tool.name === proposal.call?.name &&
      tool.target === proposal.target &&
      tool.executor === action.executor &&
      tool.version === proposal.definitionVersion &&
      tool.deviceOwnerId === proposal.deviceOwnerId,
  );
  return available ? false : close(notices.changed);
}

// Lock order for every branch transition is topic, thread, sorted operations,
// then cards. The decision and its receiving operation commit together.
// No Redis command can grant execution before that transaction is visible.
export async function decide(
  turn: LockedTurn,
  actionId: string,
  input: VisitorDecision,
  actorId: string,
  target: LockedTurn | undefined = turn.state.phase === 'committed' ? undefined : turn,
  free?: { branch: BranchHead; files?: FileVersionBatch; reservation?: Reservation },
): Promise<Accepted> {
  const { db, row, state } = turn;
  if ((input.answer || input.argumentsJson !== undefined) && !state.agentShare) revoked();
  const digest = sha256(JSON.stringify([actionId, input, actorId]));
  const prior = await priorDecision(db, row.id, actionId, digest);
  if (prior) return prior;
  if (state.stopRequested || state.accessRevoked || target?.state.stopRequested) fenced();
  await assertStillAuthorized(turn);
  // The receiver's owner is charged for the call and answers for it.
  if (target && target.row.userId !== row.userId) throw new ConversationBusy();
  let action = await lockAction(turn, actionId);
  assertPending(action, input);
  const approved = input.decision === 'approve';
  if (approved) {
    const head = target ? target.state.assistantMessageId : free?.branch.tailMessageId;
    if (await obsolete(turn, action, target, target === turn ? undefined : head))
      // Nothing was approved. The card already shows why.
      return {
        result: { turnId: row.id, acceptedSeq: turn.state.acceptedSeq, duplicate: false },
      };
  } else if (
    target &&
    target !== turn &&
    !(await inConversation(db, target.state.assistantMessageId, actionId))
  ) {
    // The refusal concerns a replaced answer. Only its card needs it.
    target = undefined;
  }
  const corrected =
    approved && input.argumentsJson !== undefined
      ? withArguments(action.proposal, input.argumentsJson)
      : undefined;
  if (corrected) action = { ...action, proposal: encode(ProposalSchema, corrected) };
  const resourceVersion = await validateDecision(
    turn,
    action,
    input,
    corrected ? free?.files : undefined,
  );
  if (corrected && free?.files?.needed) throw new ReadFileVersions();
  if (corrected) await correctCall(turn, corrected);
  let owner = target?.row.id;
  const successor = !owner && approved;
  if (successor) {
    if (!free?.reservation) throw new ReserveSuccessor();
    owner = await createSuccessor(
      turn,
      free.branch,
      action,
      digest,
      input.commandId,
      free.reservation,
    );
  }
  if (target) {
    const other = target.row;
    if (
      other.agentId !== row.agentId ||
      other.topicId !== row.topicId ||
      other.workspaceId !== row.workspaceId ||
      other.threadId !== row.threadId ||
      target.state.branchId !== state.branchId ||
      target.state.phase === 'committed'
    )
      revoked();
    if (target !== turn) await assertStillAuthorized(target);
  }
  const resolutionId = await resolveReview(db, row, actorId, action, input, reviewAction(input));
  if (!resolutionId) fenced();
  const seq = successor ? 1 : (target?.state.acceptedSeq ?? state.acceptedSeq) + 1;
  const decision: Decision = {
    resolutionId,
    actionId,
    actorId,
    commandId: input.commandId,
    digest,
    approved,
    answer: input.answer,
    arguments: corrected && input.argumentsJson,
    resourceVersion,
    text: input.text,
    version: input.version + 1,
    owner: owner ?? row.id,
    origin: row.id,
    seq,
    successor,
  };
  await closeToolCard(
    turn,
    {
      ...action,
      blockedContent: decisionContent(decision),
      status: approved ? 'approved' : 'rejected',
      version: decision.version,
      ownerTurn: decision.owner,
    },
    decision,
  );
  if (target?.state.phase === 'parked' && approved)
    await db
      .update(agentOperations)
      .set({
        status: 'running',
        updatedAt: new Date(),
      })
      .where(eq(agentOperations.id, target.row.id));
  return {
    eventId: resolutionId,
    result: { turnId: decision.owner, acceptedSeq: seq, duplicate: false },
  };
}

export async function decideForOwner(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  origin: string,
  actionId: string,
  input: VisitorDecision,
  actorId: string,
  authorize: (turn: LockedTurn) => Promise<void>,
) {
  bindRuntime(db, deployment);
  const snapshot = await readTurn(db, deployment, origin);
  await authorize(snapshot);
  const { row } = snapshot;
  if (!row.topicId) revoked();
  const topicId = row.topicId;
  let files = new FileVersionBatch();
  const attempt = (reservation?: Reservation) =>
    transact(db, async (inner) => {
      bindRuntime(inner, deployment);
      const [topic] = await inner
        .select({ metadata: topics.metadata })
        .from(topics)
        .where(and(eq(topics.id, topicId), notTrashed(topics.isDeleted)))
        .for('no key update');
      if (!topic || topic.metadata?.harness !== 'go-v1') revoked();
      const branch = await branchHead(inner, row, topicId, row.threadId, true);
      if (!branch || branch.id !== snapshot.state.branchId) fenced();
      const ids = branch.activeTurnId ? [...new Set([origin, branch.activeTurnId])] : [origin];
      await inner
        .select({ id: agentOperations.id })
        .from(agentOperations)
        .where(inArray(agentOperations.id, ids))
        .orderBy(agentOperations.id)
        .for('update');
      const turn = await readTurn(inner, deployment, origin, true);
      await authorize(turn);
      const active =
        branch.activeTurnId === origin
          ? turn
          : branch.activeTurnId
            ? await readTurn(inner, deployment, branch.activeTurnId, true)
            : undefined;
      if (!active && !row.threadId && topic.metadata?.runningOperation) fenced();
      return decide(turn, actionId, input, actorId, active, { branch, files, reservation });
    });
  // A device round trip never happens while the turn is locked.
  const enter = async (reservation?: Reservation) => {
    try {
      return await attempt(reservation);
    } catch (error) {
      if (!(error instanceof ReadFileVersions)) throw error;
      files = await files.read(deployment);
      return attempt(reservation);
    }
  };
  let accepted: Accepted;
  try {
    accepted = await enter();
  } catch (error) {
    if (!(error instanceof ReserveSuccessor)) throw error;
    const turnId =
      'op_go_' + sha256(JSON.stringify([origin, actionId, input.version + 1])).slice(0, 32);
    const slotMode = row.workspaceId ? ('exempt' as const) : ('counted' as const);
    const digest = sha256(JSON.stringify([actionId, input, actorId]));
    accepted = await withAdmission(
      db,
      {
        turnId,
        deploymentId: deployment.LOOP_DEPLOYMENT_ID,
        userId: row.userId,
        digest,
        slotMode,
        holdRequested: false,
      },
      async (grant) => {
        if (!grant.fresh) return enter();
        const profile = await negotiate(deployment);
        const { plan } = await readPlanBundle(snapshot);
        await grant.reserve(plan.route?.model, plan.route?.provider);
        return enter({ grant, profile, turnId, slotMode });
      },
    );
  }
  if (accepted.eventId) {
    try {
      const seq = await deliverDecision(db, deployment, accepted.eventId);
      if (seq) accepted.result.acceptedSeq = seq;
    } catch {
      scheduleCommand(db, deployment, accepted.eventId);
    }
  }
  return accepted.result;
}

export async function pendingDecisions(db: LobeChatDatabase, turnId: string) {
  return db
    .select({ id: resolutions.id })
    .from(resolutions)
    .innerJoin(messages, resolutionCard)
    .where(and(pending, sql`${decisionData}->>'owner'=${turnId}`))
    .orderBy(resolutions.createdAt, resolutions.id)
    .limit(32);
}

/** The decision that a person already made on this call, if it still has to
 * reach the call. */
export async function undeliveredDecision(db: LobeChatDatabase, actionId: string) {
  const [decision] = await db
    .select({ id: resolutions.id })
    .from(resolutions)
    .innerJoin(messages, resolutionCard)
    .where(and(pending, eq(resolutions.batchId, toolCardId(actionId))));
  return decision?.id;
}

// Keyset paging keeps a failing notification from blocking later decisions.
// Keep the PostgreSQL timestamp intact, including sub-millisecond precision.
export async function decisionPage(
  db: LobeChatDatabase,
  deploymentId: string,
  after?: { at: string; id: string },
) {
  return db
    .select({ id: resolutions.id, cursorAt: sql<string>`${resolutions.createdAt}::text` })
    .from(resolutions)
    .innerJoin(messages, resolutionCard)
    .innerJoin(agentOperations, sql`${agentOperations.id}=${decisionData}->>'owner'`)
    .where(
      and(
        pending,
        sql`${agentOperations.metadata}->'loop'->>'deploymentId'=${deploymentId}`,
        after &&
          sql`(${resolutions.createdAt},${resolutions.id})>(${after.at}::timestamptz,${after.id})`,
      ),
    )
    .orderBy(resolutions.createdAt, resolutions.id)
    .limit(32);
}

export async function deliverDecision(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  eventId: string,
) {
  const [entry] = await db
    .select({ d: decisionData, actor: resolutions.actorId, origin: resolutions.operationId })
    .from(resolutions)
    .innerJoin(messages, resolutionCard)
    .where(and(eq(resolutions.id, eventId), pending, eq(messages.role, 'tool')));
  const d = entry?.d;
  if (!d) return;
  if (d.origin !== entry.origin || d.actorId !== entry.actor || d.resolutionId !== eventId)
    fenced();
  bindRuntime(db, deployment);
  const seq = await transact(db, async (inner) => {
    bindRuntime(inner, deployment);
    await inner
      .select({ id: agentOperations.id })
      .from(agentOperations)
      .where(inArray(agentOperations.id, [d.origin, d.owner]))
      .orderBy(agentOperations.id)
      .for('update');
    const original = await readTurn(inner, deployment, d.origin, true);
    const target =
      d.owner === d.origin ? original : await readTurn(inner, deployment, d.owner, true);
    const [item] = await inner
      .select({ id: resolutions.id })
      .from(resolutions)
      .where(and(eq(resolutions.id, eventId), pending))
      .for('update');
    if (!item) return;
    const old = await lockAction(original, d.actionId);
    const status = d.approved ? 'approved' : 'rejected';
    let current = old;
    if (old.status === 'pending' && old.version === d.version - 1) {
      current = await changeTool(
        inner,
        d.actionId,
        {
          status,
          version: d.version,
          ownerTurn: d.owner,
          blockedContent: decisionContent(d),
          ...(d.arguments !== undefined && {
            proposal: encode(ProposalSchema, withArguments(old.proposal, d.arguments)),
            resourceVersion: d.resourceVersion ?? old.resourceVersion,
          }),
        },
        d.origin,
      );
    }
    if (current.ownerTurn !== d.owner || current.version < d.version) fenced();
    if (d.approved) await inheritApprovalPreference(original, target, d.actorId, eventId);
    if (d.origin !== d.owner) await copyTransferredTool(inner, current);
    let accepted = d.seq;
    if (target.state.phase !== 'committed' && d.approved)
      await scheduleDeadlines(target, [current]);
    if (!d.successor && target.state.phase !== 'committed') {
      const acceptedCommand = await appendCommand(
        target,
        create(CommandSchema, {
          kind: 'decision',
          commandId: d.commandId,
          actorId: d.actorId,
          text: d.text,
          action: asAction({ ...current, version: d.version, status }),
        }),
        d.digest,
      );
      accepted = acceptedCommand.result.acceptedSeq;
    }
    if (d.origin !== d.owner || !d.approved)
      await cancelDeadline(original, { kind: 'action', actionId: d.actionId });
    if (original.state.phase === 'committed')
      await writeState(original, {
        ...original.state,
        pendingCount: Math.max(0, original.state.pendingCount - 1),
      });
    const ack = new Date();
    await inner
      .update(resolutions)
      .set({ producerAckAt: ack, terminalAt: ack, status: 'completed', updatedAt: ack })
      .where(eq(resolutions.id, eventId));
    await inner
      .update(agentInterventions)
      .set({ producerAckAt: ack })
      .where(eq(agentInterventions.resolutionId, eventId));
    return accepted;
  });
  if (d.successor) await startTurn(db, deployment, d.owner);
  return seq;
}
