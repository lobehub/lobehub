import { type ExecAgentResult, readChannelRun, RequestTrigger } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { agentOperations, agents, messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { initialBranch } from '@/database/utils/loopBranch';
import { hasLoopState, sourceBinding } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import {
  type LoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { isSelfLearningEnabledInPreference } from '@/server/services/agentSignal/featureGate';
import { shouldSuppressSignal } from '@/server/services/agentSignal/suppressSignal';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import type { ExecAgentTurnDeps } from '../aiAgent/pipeline/execTurn';
import { type RunFeeClaim, shouldHoldRunFee } from '../aiAgent/pipeline/runFee';
import { resolveRunSlotPolicy, type RunSlotClaim } from '../aiAgent/pipeline/runSlot';
import { resolveRunStartingModel } from '../aiAgent/pipeline/topicModelPin';
import { setupTurn, type TurnSetupInput } from '../aiAgent/pipeline/turnSetup';
import type { RunFacts } from '../aiAgent/runFacts';
import { resolveSentAt } from '../aiAgent/sentAt';
import { assertAgentRelayHop } from '../aiAgent/sourceAttribution';
import { TopicStartReservationError } from '../aiAgent/topicStartReservation';
import type { InternalExecAgentParams } from '../aiAgent/types';
import { withAdmission } from './admission';
import { previewAdmission } from './admissionPreview';
import { verifyFiles } from './attachments';
import { negotiate, requireFeatures } from './capabilities';
import { channelBinding, senderScope } from './channelBinding';
import { bindChild, constrainChildPlan } from './childPolicy';
import { createChildThread } from './childThread';
import { planVerification } from './completionEffects';
import { deliver } from './delivery';
import { projectDeviceLookup } from './deviceDiscovery';
import { bindEpoch, bindRuntime, records, transact } from './execution';
import { prepareExternal } from './external/plan';
import { operationModelConfig } from './frozenContext';
import { registerLocalHooks, sealHostHooks } from './hostHooks';
import { directCommandId, hostTurnId } from './identity';
import { launchSourceDigest } from './launchSource';
import { assertRouteDelivery, requestFields } from './operationFields';
import { buildPlan, prepareSelection, reserveBranch, setSignalCapture, storePlan } from './plan';
import { planServices } from './planServices';
import { resolveRelay } from './sender';
import { type LoopState, loopState, operationLink, sha256 } from './state';
import { allowedParent, createTurnThread, readThread } from './threadScope';
import { setTraceDestination } from './traceDestination';
import { assertStillAuthorized, readTurn, withLockedTurn, writeState } from './transaction';
import { failHostStart } from './unstarted';
import { requireWakeSource } from './webhook';
import { workspaceDeviceFeature } from './workspaceDevice';

export type Acceptance = Pick<
  TurnSetupInput,
  | 'agentConfig'
  | 'agentSlug'
  | 'assistantAgentId'
  | 'conversationAgentId'
  | 'resolvedAgentId'
  | 'throwIfExecutionAborted'
> & {
  autoSkillIds?: string[];
  operationTaskId?: string;
  replayOnly?: boolean;
  disabledPluginIds?: string[];
  deployment?: LoopDeployment;
  runFacts: RunFacts;
  runFee: RunFeeClaim;
  runSlot: RunSlotClaim;
};

async function signalPreference(facts: RunFacts) {
  try {
    return isSelfLearningEnabledInPreference(await facts.userPreference());
  } catch {
    // A preference read failure cannot opt the user in or fail a chat.
    return false;
  }
}

function unsupported(): never {
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'This conversation requires a supported Go agent turn.',
  });
}

function topicNotFound(): never {
  throw new TRPCError({ code: 'NOT_FOUND', message: 'Topic not found.' });
}

function conflict(): never {
  throw new TRPCError({
    code: 'CONFLICT',
    message: 'The command or conversation is already owned by another turn.',
  });
}

/**
 * Unsupported requests on a bound topic must not leak onto the legacy queue.
 */
export async function acceptLoopTurn(
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  input: Acceptance,
): Promise<ExecAgentResult> {
  const { userId, workspaceId } = deps;
  const { agentConfig, resolvedAgentId, runFee, runSlot } = input;
  const { shareGate, loopSource } = params;
  const webhook = loopSource?.kind === 'webhook' ? loopSource : undefined;
  // A round of checking a finished turn: a repair, or the evidence it lacks.
  const verify = loopSource?.kind === 'verify';
  if (webhook) {
    requireWakeSource(webhook, params);
    // Cloud delivers through the post-commit queue.
    params = { ...params, hooks: undefined };
  } else if (
    params.trigger === RequestTrigger.Webhook ||
    params.trigger === RequestTrigger.McpEvent
  )
    unsupported();
  let { appContext } = params;
  const agentShare = shareGate && {
    agentId: shareGate.agentId,
    shareId: shareGate.shareId,
    visitorUserId: shareGate.visitorUserId,
  };
  // A visitor must never reserve (or replay) a command owned by the creator
  // or a different visitor, even when both supply the same optimistic id.
  // A queued legacy message was already accepted by the server before
  // this topic was upgraded. Only the internal, non-superseding drain may
  // supply this continuation. The original message ID survives every retry.
  const queued =
    params.legacySteerDelivery === true &&
    params.queuedSuccessor === true &&
    !params.interactiveStart &&
    !agentShare &&
    !loopSource &&
    !params.reservedOperationId &&
    !params.batchStart &&
    !!appContext?.topicId &&
    !!params.clientIds?.userMessageId;
  const commandId = queued
    ? 'legacy-queue:' +
      sha256(
        JSON.stringify([
          appContext?.topicId,
          appContext?.threadId ?? null,
          params.clientIds?.userMessageId,
        ]),
      )
    : directCommandId(params, resolvedAgentId, agentShare);
  const deployment = requireLoopDeployment(input.deployment);
  bindRuntime(deps.db, deployment);
  // A reservation belongs to a host, never to the optimistic IDs in a
  // client request. An accepted operation keeps that exact ID throughout.
  const reserved = params.reservedOperationId;
  if (
    reserved &&
    (!/^op_go_[\da-f]{32}$/.test(reserved) ||
      loopSource ||
      params.commandId !== 'channel:' + reserved ||
      !appContext?.topicId ||
      params.trigger !== (agentShare ? RequestTrigger.AgentShare : 'channel'))
  )
    unsupported();
  const cli = !agentShare && !loopSource && params.trigger === RequestTrigger.Cli;
  const batch =
    params.batchStart === true &&
    !agentShare &&
    !loopSource &&
    params.trigger === RequestTrigger.Chat;
  if (
    !commandId ||
    commandId.length > 512 ||
    (params.legacySteerDelivery && !queued) ||
    (!queued && !loopSource && !params.clientCapabilities?.includes('go-v1')) ||
    (!params.interactiveStart &&
      !queued &&
      !agentShare &&
      !loopSource &&
      !cli &&
      !batch &&
      !reserved) ||
    (loopSource && (!loopSource.sourceId || agentShare)) ||
    (loopSource?.kind === 'child'
      ? params.parentOperationId !== loopSource.parentTurn ||
        !appContext?.isSubAgent ||
        !appContext.isolationThread ||
        !appContext.topicId
      : verify !== !!params.parentOperationId ||
        !!appContext?.isSubAgent ||
        !!appContext?.isolationThread) ||
    verify !== (params.trigger === RequestTrigger.Verify) ||
    (verify && (!params.suppressUserMessage || !appContext?.topicId)) ||
    (!!params.ephemeralUserMessage && !verify) ||
    appContext?.orchestrationRole === 'member' ||
    params.approvalResolutionRequestId ||
    params.autoStart === false ||
    (agentShare && agentShare.agentId !== resolvedAgentId) ||
    params.hooks?.some(
      (hook) => !hook.webhook || !['afterStep', 'onComplete'].includes(hook.type),
    ) ||
    (params.suppressUserMessage &&
      !verify &&
      ((loopSource?.kind !== 'scheduled' && loopSource?.kind !== 'callback') ||
        !params.parentMessageId)) ||
    (loopSource?.kind === 'callback' && params.trigger !== RequestTrigger.TaskCallback) ||
    params.resumeApproval ||
    params.resumeApprovals?.length ||
    params.resumeToolResult ||
    params.steer ||
    (params.historyRev !== undefined &&
      (!Number.isSafeInteger(params.historyRev) || params.historyRev < 0)) ||
    (!loopSource &&
      !cli &&
      !reserved &&
      params.trigger !== (agentShare ? RequestTrigger.AgentShare : RequestTrigger.Chat)) ||
    (appContext?.taskId && !input.operationTaskId) ||
    (params.files?.length && loopSource?.kind !== 'bot') ||
    input.conversationAgentId !== resolvedAgentId ||
    input.assistantAgentId !== resolvedAgentId
  )
    unsupported();

  const newThread = !appContext?.threadId && appContext?.newThread;
  if (
    newThread &&
    (!appContext?.topicId || loopSource || reserved || params.resume || params.parentMessageId)
  )
    unsupported();
  const operationId = reserved ?? hostTurnId(deps, commandId);
  const commandDigest = sha256(
    JSON.stringify([
      resolvedAgentId,
      agentShare,
      loopSource?.kind,
      ...(loopSource?.kind === 'child' ? [loopSource.parentTurn, loopSource.dispatchId] : []),
      input.operationTaskId,
      params.trigger,
      params.instructions,
      appContext?.topicId,
      params.prompt,
      params.model,
      params.provider,
      params.clientIds,
      params.userMessage,
      params.title,
      params.parentMessageId,
      params.fileIds,
      params.selectedToolIds,
      params.selectedSkillIds,
      params.deviceId,
      appContext?.threadId,
      ...(newThread
        ? [
            {
              type: newThread.type,
              source: newThread.sourceMessageId,
              parent: newThread.parentThreadId,
              title: newThread.title,
            },
          ]
        : []),
      ...(appContext?.projectId || appContext?.projectWorkingDirectoryId
        ? [
            {
              projectId: appContext.projectId,
              projectWorkingDirectoryId: appContext.projectWorkingDirectoryId,
            },
          ]
        : []),
      ...(params.sourceOperationId === undefined
        ? []
        : [{ sourceOperationId: params.sourceOperationId }]),
      ...(params.historyRev === undefined ? [] : [params.historyRev]),
    ]),
  );
  const afterCommit: (() => unknown)[] = [];
  const slotMode = resolveRunSlotPolicy(
    { ...params, parentMessageId: undefined, resume: false },
    { agentConfig, workspaceId },
  );
  const accepted = await withAdmission(
    deps.db,
    {
      slotMode,
      // Approval and steering continuations use the inbox. A direct retry
      // from history is an independent turn, even with resume=true.
      holdRequested: shouldHoldRunFee({ ...params, resume: false }, { workspaceId }),
      deploymentId: deployment.LOOP_DEPLOYMENT_ID,
      digest: commandDigest,
      turnId: operationId,
      userId,
    },
    async (grant) => {
      if (grant.fresh && input.replayOnly) conflict();
      const profile = grant.fresh ? await negotiate(deployment) : undefined;
      const supported = profile?.supported;
      if (supported && agentShare) requireFeatures(supported, ['visitor.v1']);
      async function existingOperation(db: LobeChatDatabase, lock: boolean) {
        const query = db
          .select({
            metadata: agentOperations.metadata,
            workspaceId: agentOperations.workspaceId,
            status: agentOperations.status,
            trigger: agentOperations.trigger,
            userId: agentOperations.userId,
            createdAt: agentOperations.createdAt,
            topicId: agentOperations.topicId,
            threadId: agentOperations.threadId,
            agentId: agentOperations.agentId,
            appContext: agentOperations.appContext,
          })
          .from(agentOperations)
          .where(eq(agentOperations.id, operationId));
        const [existing] = await (lock ? query.for('update') : query);
        if (
          reserved &&
          (!existing ||
            !readChannelRun(existing.metadata) ||
            existing.userId !== userId ||
            existing.agentId !== resolvedAgentId ||
            existing.topicId !== appContext?.topicId ||
            (existing.workspaceId ?? undefined) !== workspaceId)
        )
          conflict();
        const consumeReservation = !!reserved && existing && !existing.metadata?.loop;
        if (consumeReservation && (existing.status !== 'idle' || existing.trigger !== 'channel'))
          conflict();
        return { existing, consumeReservation };
      }
      // A channel reservation can be retired before admission begins. A
      // second check under its row lock fences a concurrent cancellation.
      const reservation =
        grant.fresh && reserved ? await existingOperation(deps.db, false) : undefined;
      const preflightChannel = channelBinding(
        { userId, workspaceId },
        reservation?.existing?.appContext?.channelBinding,
      );
      if (preflightChannel && agentShare) conflict();
      const hostContext = grant.fresh ? await sealHostHooks(operationId, params.hooks) : undefined;
      let inheritedSender = false;
      if (grant.fresh && loopSource?.kind === 'child') {
        const parent = await readTurn(deps.db, deployment, loopSource.parentTurn);
        if (
          parent.row.userId !== userId ||
          (parent.row.workspaceId ?? undefined) !== workspaceId ||
          parent.row.topicId !== appContext?.topicId
        )
          conflict();
        inheritedSender = !!channelBinding(parent.row, parent.row.appContext?.channelBinding);
      }
      const options =
        agentShare || preflightChannel || inheritedSender
          ? { includeShareVisitor: true }
          : undefined;
      async function startingModel(topicModel: TopicModel) {
        return resolveRunStartingModel(
          { topicModel },
          {
            agentConfig,
            modelOverride: params.model,
            providerOverride: params.provider,
            resolvedAgentId,
            topicId: appContext?.topicId,
          },
        );
      }
      async function checkOwner(tx: LobeChatDatabase) {
        const [owner] = await tx
          .select({ id: agents.id })
          .from(agents)
          .where(
            and(
              eq(agents.id, resolvedAgentId),
              notTrashed(agents.isDeleted),
              workspaceId
                ? eq(agents.workspaceId, workspaceId)
                : and(eq(agents.userId, userId), isNull(agents.workspaceId)),
            ),
          );
        if (!owner) unsupported();
        // The first check protects reservation. The second runs again on the
        // transaction connection after slow discovery and before messages.
        if (workspaceId)
          await assertCanUseWorkspaceAgent({
            db: tx,
            userId,
            workspaceId,
            agentId: resolvedAgentId,
            groupId: appContext?.groupId,
          });
      }
      let preview: Awaited<ReturnType<typeof previewAdmission>>;
      let optedIn = false;
      if (grant.fresh) {
        if (!profile) conflict();
        await checkOwner(deps.db);
        const initial = await startingModel(
          new TopicModel(deps.db, userId, workspaceId, undefined, options),
        );
        // It was deleted after the request chose this engine.
        if (appContext?.topicId && !initial.topic) topicNotFound();
        if (appContext?.topicId && initial.topic?.metadata?.harness !== 'go-v1') unsupported();
        await grant.reserve(initial.model, initial.provider, agentShare);
        // Reuse the same memoized read as agent.user.message and discovery
        // before taking topic locks. Visitors cannot opt in on the owner's behalf.
        const signals =
          !agentShare &&
          !appContext?.agentSignal &&
          !shouldSuppressSignal({ appContext, slug: agentConfig.slug ?? undefined }) &&
          signalPreference(input.runFacts);
        preview = await previewAdmission(
          {
            ...planServices({ db: deps.db, userId, workspaceId }, false),
            getMarketService: (facts, opts) => deps.getMarketService(facts, opts),
            afterAdmission: (work) => afterCommit.push(work),
          },
          input,
          params,
          initial,
          deployment,
          profile,
        );
        optedIn = await signals;
      }
      const result = await transact(deps.db, async (tx) => {
        bindRuntime(tx as unknown as LobeChatDatabase, deployment);
        // Serialize only this user's command, including its first insert. A retry
        // observes the existing receipt before touching concurrency or fee holds.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${operationId}, 0))`);
        const { existing, consumeReservation } = await existingOperation(
          tx as unknown as LobeChatDatabase,
          true,
        );
        if (existing && !consumeReservation) {
          const state = loopState(existing, deployment.LOOP_DEPLOYMENT_ID);
          if (
            !state ||
            existing.userId !== userId ||
            (existing.workspaceId ?? undefined) !== workspaceId ||
            state.commandDigest !== commandDigest ||
            !existing.topicId ||
            (newThread && !existing.threadId) ||
            !existing.appContext?.sourceMessageId ||
            existing.agentId !== resolvedAgentId
          )
            conflict();
          await assertStillAuthorized(
            await readTurn(tx as unknown as LobeChatDatabase, deployment, operationId),
          );
          return {
            createdThreadId: newThread ? (existing.threadId ?? undefined) : undefined,
            hasHooks: false,
            startPending: false,
            assistantMessageId: state.assistantMessageId,
            createdAt: existing.createdAt,
            topicId: existing.topicId,
            userMessageId: existing.appContext.sourceMessageId,
            generation: state.generation,
            heteroType: state.external?.agentType ?? null,
            historyRev: state.historyRev,
            eventId: undefined,
          };
        }

        if (!grant.fresh) conflict();
        const db = tx as unknown as LobeChatDatabase;
        bindEpoch(db, operationId, 0, {});
        await checkOwner(db);
        // Locked reads must also work with a one-connection pool.
        const runFacts = input.runFacts.withDatabase?.(db) ?? input.runFacts;
        const child =
          loopSource?.kind === 'child'
            ? await bindChild(
                db,
                deployment,
                loopSource,
                { userId, workspaceId },
                resolvedAgentId,
                params.prompt,
              )
            : undefined;
        if (child) {
          if (
            appContext?.topicId !== child.topicId ||
            child.selector?.model !== params.model ||
            child.selector?.provider !== params.provider
          )
            unsupported();
          appContext = {
            ...appContext,
            threadId: await createChildThread(db, child, operationId, appContext.threadId),
          };
        }
        const agentSender = agentShare
          ? undefined
          : (params.agentSender ??
            (await resolveRelay(
              db,
              { userId, workspaceId },
              resolvedAgentId,
              params.sourceOperationId,
            )));
        assertAgentRelayHop(agentSender);

        const channel = channelBinding(
          { userId, workspaceId },
          child?.parent.row.appContext?.channelBinding ??
            (consumeReservation ? existing?.appContext?.channelBinding : undefined),
        );
        if (consumeReservation && JSON.stringify(channel) !== JSON.stringify(preflightChannel))
          conflict();
        const senderTopic = !!agentShare || !!channel;
        const topicModel = new TopicModel(
          db,
          userId,
          workspaceId,
          undefined,
          senderTopic ? { includeShareVisitor: true } : undefined,
        );
        if (appContext?.topicId) {
          const [bound] = await tx
            .select({ metadata: topics.metadata })
            .from(topics)
            .where(
              and(
                eq(topics.id, appContext.topicId),
                notTrashed(topics.isDeleted),
                workspaceId
                  ? eq(topics.workspaceId, workspaceId)
                  : and(eq(topics.userId, userId), isNull(topics.workspaceId)),
                child ? undefined : eq(topics.agentId, resolvedAgentId),
                senderScope(db, { userId, workspaceId }, agentShare?.visitorUserId, channel),
              ),
            )
            .for('no key update');
          if (!bound) topicNotFound();
          if (bound.metadata?.harness !== 'go-v1') unsupported();
          if (!child && !newThread && !appContext.threadId && bound.metadata.runningOperation) {
            if (webhook) throw new TopicStartReservationError('Webhook topic is already running.');
            conflict();
          }
        }
        if (appContext?.threadId && !appContext.topicId) unsupported();
        const createdThreadId = newThread
          ? await createTurnThread(db, deps, params)
          : params.createdThreadId;
        if (newThread) appContext = { ...appContext, threadId: createdThreadId };
        const selectedThread =
          !child && appContext?.threadId && appContext.topicId
            ? await readThread(db, { userId, workspaceId }, appContext.topicId, appContext.threadId)
            : undefined;
        const starting = await startingModel(topicModel);
        preview?.verify(starting);
        grant.check(starting.model, starting.provider, agentShare);
        if (verify && !params.parentMessageId)
          params = {
            ...params,
            parentMessageId: await new MessageModel(
              db,
              userId,
              workspaceId,
            ).getLastMainThreadSpineMessageId(appContext!.topicId!),
          };
        if (params.parentMessageId) {
          if (!appContext?.topicId) unsupported();
          const [parent] = await tx
            .select({ id: messages.id, threadId: messages.threadId })
            .from(messages)
            .where(
              and(
                eq(messages.id, params.parentMessageId),
                notTrashed(messages.isDeleted),
                eq(messages.topicId, appContext.topicId),
                workspaceId
                  ? eq(messages.workspaceId, workspaceId)
                  : and(eq(messages.userId, userId), isNull(messages.workspaceId)),
              ),
            );
          if (!parent || !allowedParent(parent, appContext.threadId, selectedThread)) unsupported();
        }
        await verifyFiles(db, { userId, workspaceId, agentShare }, params.fileIds);
        const projectDevice = projectDeviceLookup(
          { db, userId, workspaceId },
          deployment,
          profile?.gateway,
          !agentShare && !!supported?.includes(workspaceDeviceFeature),
        );
        const readers = planServices({ db, userId, workspaceId }, senderTopic);
        const selection = prepareSelection(
          preview?.plan,
          {
            ...readers,
            getMarketService: (facts, options) => deps.getMarketService(facts, options),
            projectDevice,
          },
          { ...params, appContext },
          { ...input, runFacts },
          deployment,
          supported ?? [],
          profile?.gateway,
        );
        const startedAt = new Date();
        const initialLoop =
          !appContext?.topicId && !agentShare && preview
            ? {
                branch: {
                  ...initialBranch(),
                  activeTurnId: operationId,
                  generation: 1,
                  historyRev: 1,
                },
                running: {
                  assistantMessageId: preview.ids.assistantMessageId,
                  engine: 'go-v1' as const,
                  generation: 1,
                  turnId: operationId,
                  heteroType: null,
                  operationId,
                  scope: appContext?.scope ?? undefined,
                  startedAt: startedAt.toISOString(),
                },
              }
            : undefined;
        const turn = await setupTurn(
          {
            initialLoop,
            queuedEntryIds: queued ? params.queuedEntryIds : undefined,
            prepareUserContent: selection.prepareUserContent,
            isProjectDeviceOnline: projectDevice.check,
            afterCommit: (work) => afterCommit.push(work),
            operationId,
            db,
            messageModel: readers.messageModel,
            workspaceId,
            runFacts,
            topicModel,
            userId,
          },
          {
            agentConfig,
            agentSlug: input.agentSlug,
            agentSender,
            botContext: params.botContext,
            botSender: params.botSender,
            cronJobId: params.cronJobId,
            externalOrigin: params.externalOrigin,
            webhookThread: params.webhookThread,
            extensions: params.extensions,
            files: params.files,
            openedByTopicId: params.openedByTopicId,
            operationTaskId: input.operationTaskId,
            appContext,
            assistantAgentId: input.assistantAgentId,
            clientIds: preview?.ids ?? params.clientIds,
            attachedFileIds: params.fileIds,
            createdThreadId,
            parentMessageId: params.parentMessageId,
            requestedDeviceId: params.deviceId,
            reservedOperationId: reserved,
            requireDevice: params.requireDevice,
            selectedSkillIds: params.selectedSkillIds,
            selectedToolIds: params.selectedToolIds,
            sourceDeviceId: params.sourceDeviceId,
            conversationAgentId: input.conversationAgentId,
            modelOverride: params.model,
            prompt: params.prompt,
            providerOverride: params.provider,
            resolvedAgentId,
            reusedTopic: starting.topic,
            runFromHistory: !!params.resume || !!params.suppressUserMessage,
            resume: params.resume,
            sentAt: resolveSentAt(
              () => runFacts.userSettings(agentShare?.visitorUserId),
              params.sentAt ?? new Date(),
            ),
            shareGate,
            throwIfExecutionAborted: input.throwIfExecutionAborted,
            title: params.title,
            trigger: params.trigger,
            userMessage: params.userMessage,
          },
        );
        const userMessageId = turn.userMessageId ?? params.parentMessageId;
        if (
          !userMessageId ||
          !turn.model ||
          !turn.provider ||
          (!turn.isHeteroAgent &&
            (turn.model !== starting.model || turn.provider !== starting.provider))
        )
          unsupported();
        const external = await prepareExternal(
          db,
          deps,
          operationId,
          deployment,
          params,
          input,
          turn,
        );
        const branch =
          initialLoop?.branch ??
          (await reserveBranch(
            db,
            deps,
            turn.topicId,
            operationId,
            appContext?.threadId,
            preview?.historyRev ?? params.historyRev,
            child || appContext?.threadId
              ? undefined
              : async (next) => {
                  // One write claims the branch and shows the topic as running.
                  const [saved] = await topicModel.updateMetadata(
                    turn.topicId,
                    {
                      harness: 'go-v1',
                      runningOperation: {
                        assistantMessageId: turn.assistantMessageId,
                        engine: 'go-v1',
                        generation: next.generation,
                        turnId: operationId,
                        heteroType: external?.head.agentType ?? null,
                        operationId,
                        scope: appContext?.scope ?? undefined,
                        startedAt: startedAt.toISOString(),
                      },
                    },
                    { loopBranch: next, status: 'running' },
                  );
                  return !!saved;
                },
          ));
        const { history, plan, sources } = await buildPlan(
          {
            ...readers,
            getMarketService: (facts, options) => deps.getMarketService(facts, options),
            projectDevice,
          },
          child || newThread ? { ...params, appContext } : params,
          { ...input, runFacts },
          turn,
          deployment,
          branch.generation,
          commandId,
          child?.child.virtual ? supported?.filter((feature) => feature !== 'child.v1') : supported,
          external,
          profile?.gateway,
          selection.plan,
        );
        if (child) await constrainChildPlan(plan, child);
        assertRouteDelivery(params, { agentId: resolvedAgentId, userId, workspaceId }, plan);
        if (!profile) conflict();
        const agentSignals = !external && optedIn;
        setSignalCapture(plan, profile.supported, agentSignals);
        requireFeatures(profile.supported, plan.features);
        plan.gateway = profile.gateway;
        const traceRef = setTraceDestination(plan, { userId, workspaceId }, operationId, startedAt);
        const state: LoopState = {
          traceRef,
          originalMessageId: userMessageId,
          activeAssistantId: turn.assistantMessageId,
          placeholderIteration: 1,
          gatewayRouteVersion: Number(profile.gateway.agentRouteVersion),
          slotMode,
          slotRenewedAtMs: slotMode === 'exempt' ? undefined : startedAt.getTime(),
          agentShare,
          hasHooks: hostContext ? true : undefined,
          webhookWake: webhook?.grant,
          startPending: params.onOperationCreated ? true : undefined,
          trigger: turn.requestTriggerMetadata.trigger,
          billingAgentId: child?.billingAgentId ?? resolvedAgentId,
          branchId: branch.id,
          causeId: commandId,
          sourceDigest: launchSourceDigest(
            { ...params, appContext },
            turn,
            selection.plan?.selectedContent,
          ),
          child: child?.child,
          external: external?.head,
          generation: branch.generation,
          historyRev: branch.historyRev,
          epoch: 0,
          acceptedSeq: 1,
          pendingCount: 0,
          traceSeq: 0,
          ...(agentSignals && { agentSignals: true as const }),
          tracePolicy: plan.tracePolicy === 'full' ? 'full' : 'off',
          assistantMessageId: turn.assistantMessageId,
          commandDigest,
          deploymentId: deployment.LOOP_DEPLOYMENT_ID,
          historyCount: agentConfig.chatConfig?.enableHistoryCount
            ? agentConfig.chatConfig.historyCount
            : undefined,
          pending: true,
          phase: 'queued',
        };
        const fields = requestFields(
          { ...params, appContext },
          operationId,
          turn.topicEditingGroupId,
        );
        const values = {
          agentId: resolvedAgentId,
          maxSteps: fields.maxSteps,
          appContext: {
            ...fields.appContext,
            ...(channel && { channelBinding: channel }),
            sourceMessageId: userMessageId,
            sourceBinding: sourceBinding({
              userId,
              workspaceId,
              agentId: resolvedAgentId,
              topicId: turn.topicId,
              threadId: appContext?.threadId,
            }),
          },
          stepCount: 0,
          llmCalls: 0,
          toolCalls: 0,
          threadId: appContext?.threadId,
          chatGroupId: appContext?.groupId,
          workspaceId,
          id: operationId,
          metadata: { ...existing?.metadata, ...fields.metadata, loop: operationLink(state) },
          parentOperationId: child?.child.parentTurn ?? params.parentOperationId,
          model: turn.model,
          modelRuntimeConfig: operationModelConfig(plan, turn.model, turn.provider),
          provider: turn.provider,
          startedAt,
          status: 'running' as const,
          topicId: turn.topicId,
          taskId: input.operationTaskId,
          trigger: params.trigger,
          userId,
        };
        // The SELECT FOR UPDATE above serializes a simultaneous retirement
        // with this promotion, all message writes and the durable wake.
        const projection = { createdAt: agentOperations.createdAt };
        const [operation] = await (consumeReservation
          ? tx
              .update(agentOperations)
              .set(values)
              .where(
                and(
                  eq(agentOperations.id, operationId),
                  eq(agentOperations.status, 'idle'),
                  sql`not ${hasLoopState()}`,
                ),
              )
              .returning(projection)
          : tx.insert(agentOperations).values(values).returning(projection));
        if (!operation) conflict();
        // The host can now recover a crash between SQL commit and Start.
        // The provisional record cannot be claimed until Start publishes it.
        await records(db, operationId).write('head', 'state', state);
        await storePlan(db, operationId, branch.id, plan, hostContext, sources, undefined, history);
        if (webhook)
          await webhook.accept(db, operationId, {
            userId,
            workspaceId,
            agentId: resolvedAgentId,
            topicId: turn.topicId,
          });
        if (input.operationTaskId)
          afterCommit.push(() =>
            planVerification(deps.db, {
              ...values,
              workspaceId: workspaceId ?? null,
              parentOperationId: values.parentOperationId ?? null,
            }),
          );
        const eventId = state.startPending ? undefined : operationId;
        await grant.bind(
          db,
          {
            id: branch.id,
            generation: branch.generation,
            workspaceId,
            topicId: turn.topicId,
            threadId: appContext?.threadId,
          },
          startedAt,
        );
        return {
          createdThreadId,
          hasHooks: state.hasHooks,
          startPending: state.startPending,
          assistantMessageId: turn.assistantMessageId,
          createdAt: operation.createdAt,
          topicId: turn.topicId,
          userMessageId,
          generation: branch.generation,
          historyRev: branch.historyRev,
          heteroType: external?.head.agentType ?? null,
          eventId,
        };
      });
      return result;
    },
  );
  runSlot.handedOff = true;
  runFee.handedOff = true;
  // The sealed copy is already stored, so reconciliation can start this turn
  // without its admitting process. Only a callback has to finish here first.
  if (accepted.hasHooks) registerLocalHooks(operationId, params.hooks);
  if (accepted.startPending) {
    try {
      await params.onOperationCreated?.(operationId);
      accepted.eventId = await withLockedTurn(deps.db, deployment, operationId, async (turn) => {
        if (!turn.state.startPending || turn.state.phase !== 'queued') conflict();
        await writeState(turn, { ...turn.state, startPending: undefined });
        return operationId;
      });
    } catch (error) {
      await failHostStart(deps.db, deployment, operationId);
      throw error;
    }
  }
  if (accepted.eventId) afterUnscoped(() => deliver(deps.db, deployment, accepted.eventId!));
  for (const work of afterCommit) afterUnscoped(work);
  return {
    agentId: resolvedAgentId,
    assistantMessageId: accepted.assistantMessageId,
    autoStarted: true,
    createdAt: accepted.createdAt.toISOString(),
    ...(accepted.createdThreadId && { createdThreadId: accepted.createdThreadId }),
    engine: 'go-v1',
    generation: accepted.generation,
    historyRev: accepted.historyRev,
    heteroType: accepted.heteroType,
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
