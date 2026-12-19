import { type ExecAgentResult, RequestTrigger } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { agentOperations, agents, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { type LoopDeployment, requireLoopUser } from '@/server/modules/AgentLoop/configuration';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import type { ExecAgentTurnDeps } from '../aiAgent/pipeline/execTurn';
import {
  bindRunFee,
  claimRunFee,
  type RunFeeClaim,
  shouldHoldRunFee,
} from '../aiAgent/pipeline/runFee';
import {
  bindRunSlot,
  claimRunSlot,
  resolveRunSlotPolicy,
  type RunSlotClaim,
} from '../aiAgent/pipeline/runSlot';
import { resolveRunStartingModel } from '../aiAgent/pipeline/topicModelPin';
import { setupTurn, type TurnSetupInput } from '../aiAgent/pipeline/turnSetup';
import type { RunFacts } from '../aiAgent/runFacts';
import { resolveSentAt } from '../aiAgent/sentAt';
import type { InternalExecAgentParams } from '../aiAgent/types';
import { resolveModelDeployment } from './modelDeployment';
import { wakeTurn } from './outbox';
import { type LoopState, loopState, sha256 } from './state';

type Acceptance = Pick<
  TurnSetupInput,
  | 'agentConfig'
  | 'agentSlug'
  | 'assistantAgentId'
  | 'conversationAgentId'
  | 'resolvedAgentId'
  | 'throwIfExecutionAborted'
> & {
  deployment?: LoopDeployment;
  runFacts: RunFacts;
  runFee: RunFeeClaim;
  runSlot: RunSlotClaim;
};

function unsupported(): never {
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'This conversation requires a supported Go agent turn.',
  });
}

function conflict(): never {
  throw new TRPCError({
    code: 'CONFLICT',
    message: 'The command or conversation is already owned by another turn.',
  });
}

/**
 * Only the ordinary composer text path is enabled in the initial deployment.
 * Unsupported requests on a bound topic must not leak onto the legacy queue.
 */
export async function acceptLoopTurn(
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  input: Acceptance,
): Promise<ExecAgentResult> {
  const { userId } = deps;
  const { agentConfig, resolvedAgentId, runFacts, runFee, runSlot } = input;
  const { appContext, commandId } = params;
  const deployment = requireLoopUser(userId, input.deployment);
  if (
    !commandId ||
    !params.clientCapabilities?.includes('go-v1') ||
    !params.interactiveStart ||
    params.autoStart === false ||
    !deployment.LOOP_ENABLED_AGENTS.includes(resolvedAgentId) ||
    deps.workspaceId ||
    params.shareGate ||
    params.hooks ||
    params.onOperationCreated ||
    params.parentOperationId ||
    params.parentMessageId ||
    params.sourceOperationId ||
    params.suppressUserMessage ||
    params.resume ||
    params.resumeApproval ||
    params.resumeApprovals?.length ||
    params.resumeToolResult ||
    params.steer ||
    params.trigger !== RequestTrigger.Chat ||
    appContext?.threadId ||
    appContext?.groupId ||
    appContext?.newThread ||
    appContext?.taskId ||
    appContext?.isSubAgent ||
    params.existingMessageIds?.length ||
    params.mentionedAgents?.length ||
    params.fileIds?.length ||
    params.files?.length ||
    params.selectedToolIds?.length ||
    params.selectedSkillIds?.length ||
    params.requireDevice ||
    params.additionalContexts?.length ||
    params.userMessage?.metadata?.contextSelections?.length ||
    params.userMessage?.metadata?.pageSelections?.length ||
    params.userMessage?.metadata?.localSystemToolSnapshots?.length ||
    agentConfig.agencyConfig?.heterogeneousProvider ||
    input.conversationAgentId !== resolvedAgentId ||
    input.assistantAgentId !== resolvedAgentId
  )
    unsupported();

  const operationId = 'op_go_' + sha256(JSON.stringify([userId, commandId])).slice(0, 32);
  const commandDigest = sha256(
    JSON.stringify([
      resolvedAgentId,
      appContext?.topicId,
      params.prompt,
      params.model,
      params.provider,
      params.clientIds,
      params.userMessage,
      params.title,
    ]),
  );
  const afterCommit: (() => void)[] = [];
  const accepted = await deps.db.transaction(async (tx) => {
    // Serialize only this user's command, including its first insert. A retry
    // observes the existing receipt before touching concurrency or fee holds.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${operationId}, 0))`);
    const [existing] = await tx
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId));
    if (existing) {
      const state = loopState(existing, deployment.LOOP_DEPLOYMENT_ID);
      if (
        !state ||
        existing.userId !== userId ||
        state.commandDigest !== commandDigest ||
        !existing.topicId ||
        !existing.appContext?.sourceMessageId ||
        existing.agentId !== resolvedAgentId
      )
        conflict();
      return {
        assistantMessageId: state.assistantMessageId,
        createdAt: existing.createdAt,
        topicId: existing.topicId,
        userMessageId: existing.appContext.sourceMessageId,
        wake: state.phase === 'queued',
      };
    }

    const [owner] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(eq(agents.id, resolvedAgentId), eq(agents.userId, userId), isNull(agents.workspaceId)),
      );
    if (!owner) unsupported();

    const db = tx as unknown as LobeChatDatabase;
    const topicModel = new TopicModel(db, userId);
    if (appContext?.topicId) {
      const [bound] = await tx
        .select({ metadata: topics.metadata })
        .from(topics)
        .where(
          and(
            eq(topics.id, appContext.topicId),
            eq(topics.userId, userId),
            eq(topics.agentId, resolvedAgentId),
            isNull(topics.workspaceId),
          ),
        )
        .for('update');
      if (bound?.metadata?.harness !== 'go-v1') unsupported();
      if (bound.metadata.runningOperation) conflict();
    }
    const starting = await resolveRunStartingModel(
      { topicModel },
      {
        agentConfig,
        modelOverride: params.model,
        providerOverride: params.provider,
        resolvedAgentId,
        topicId: appContext?.topicId,
      },
    );
    if (!starting.model || !starting.provider) unsupported();
    const modelDeployment = await resolveModelDeployment(
      db,
      userId,
      starting.provider,
      starting.model,
    );
    await claimRunSlot(runSlot, {
      policy: resolveRunSlotPolicy(params, { agentConfig }),
      userId,
    });
    await claimRunFee(runFee, {
      hold: shouldHoldRunFee(params, {}),
      model: starting.model,
      provider: starting.provider,
      userId,
    });

    const turn = await setupTurn(
      {
        afterCommit: (work) => afterCommit.push(work),
        db,
        messageModel: new MessageModel(db, userId),
        runFacts,
        topicModel,
        userId,
      },
      {
        agentConfig,
        agentSlug: input.agentSlug,
        appContext,
        assistantAgentId: input.assistantAgentId,
        clientIds: params.clientIds,
        conversationAgentId: input.conversationAgentId,
        modelOverride: params.model,
        prompt: params.prompt,
        providerOverride: params.provider,
        resolvedAgentId,
        reusedTopic: starting.topic,
        runFromHistory: false,
        sentAt: resolveSentAt(() => runFacts.userSettings(), params.sentAt ?? new Date()),
        throwIfExecutionAborted: input.throwIfExecutionAborted,
        title: params.title,
        trigger: params.trigger,
        userMessage: params.userMessage,
      },
    );
    if (
      !turn.userMessageId ||
      !turn.model ||
      !turn.provider ||
      turn.isHeteroAgent ||
      turn.model !== starting.model ||
      turn.provider !== starting.provider
    )
      unsupported();
    const startedAt = new Date();
    const state: LoopState = {
      assistantMessageId: turn.assistantMessageId,
      commandDigest,
      deploymentId: deployment.LOOP_DEPLOYMENT_ID,
      modelDeployment,
      historyCount: agentConfig.chatConfig?.enableHistoryCount
        ? agentConfig.chatConfig.historyCount
        : undefined,
      pending: true,
      phase: 'queued',
      systemRole: agentConfig.systemRole ?? undefined,
    };
    const [operation] = await tx
      .insert(agentOperations)
      .values({
        agentId: resolvedAgentId,
        appContext: { scope: appContext?.scope, sourceMessageId: turn.userMessageId },
        id: operationId,
        metadata: { loop: state },
        model: turn.model,
        provider: turn.provider,
        // In flight, but not owned by the legacy running-operation reaper.
        startedAt,
        status: 'idle',
        topicId: turn.topicId,
        trigger: params.trigger,
        userId,
      })
      .returning({ createdAt: agentOperations.createdAt });
    const [saved] = await topicModel.updateMetadata(
      turn.topicId,
      {
        harness: 'go-v1',
        runningOperation: {
          assistantMessageId: turn.assistantMessageId,
          engine: 'go-v1',
          heteroType: null,
          operationId,
          scope: appContext?.scope ?? undefined,
          startedAt: startedAt.toISOString(),
        },
      },
      { status: 'running' },
    );
    if (!saved) conflict();
    await bindRunSlot(runSlot, userId, operationId);
    await bindRunFee(runFee, userId, operationId);
    return {
      assistantMessageId: turn.assistantMessageId,
      createdAt: operation.createdAt,
      topicId: turn.topicId,
      userMessageId: turn.userMessageId,
      wake: true,
    };
  });
  runSlot.handedOff = true;
  runFee.handedOff = true;
  if (accepted.wake) afterUnscoped(() => wakeTurn(operationId, deployment));
  for (const work of afterCommit) afterUnscoped(work);
  return {
    agentId: resolvedAgentId,
    assistantMessageId: accepted.assistantMessageId,
    autoStarted: true,
    createdAt: accepted.createdAt.toISOString(),
    engine: 'go-v1',
    heteroType: null,
    message: 'Operation accepted',
    operationId,
    status: 'created',
    success: true,
    timestamp: accepted.createdAt.toISOString(),
    topicId: accepted.topicId,
    turnId: operationId,
    userMessageId: accepted.userMessageId,
  };
}
