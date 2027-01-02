import {
  getHeterogeneousAgentSteerCapability,
  HETEROGENEOUS_PROVIDER_BINDING_LOCAL_ONLY_ERROR,
  isExternalAgentType,
} from '@lobechat/heterogeneous-agents';
import type { ExecAgentResult } from '@lobechat/types';
import {
  ChatErrorType,
  HETEROGENEOUS_AGENT_DEFAULT_SELECTION,
  resolveHeterogeneousRuntimeConfig,
} from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import debug from 'debug';

import { resolveHeteroBrainRoute } from '@/business/server/heteroBrainRoute';
import { signUserJWT } from '@/libs/trpc/utils/internalJwt';
import {
  createAgentStateManager,
  createStreamEventManager,
} from '@/server/modules/AgentRuntime/factory';
import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { redisService } from '@/server/services/redis';

import type { ExecRunContext } from '../../types';
import { traceHeteroStage } from '../sendTracing';
import { dispatchBrainHandRun } from './brainHand';
import { isDeferredHeteroDispatchEnabled, shouldDeferHeteroDispatch } from './deferDispatchGate';
import { deferCliDeviceDispatch, dispatchToCliDevice, dispatchToWakingCliDevice } from './device';
import { recordHeteroDeviceRoute } from './deviceRoute';
import { queueToExternalInbox } from './inbox';
import { prepareHeteroRun } from './prepare';
import { dispatchToPlatformDevice } from './remote';
import { resolveHeteroRouting } from './routing';
import { spawnInCloudSandbox } from './sandbox';
import type { HeteroDispatchDeps, HeteroDispatchInput, HeteroRun } from './types';
import { failHeteroDispatch, heteroErrorResult, markRunPlaceholder, settleInOrder } from './utils';

export type { HeteroDispatchDeps, HeteroDispatchInput } from './types';

const log = debug('lobe-server:ai-agent-service');

/**
 * Stage 3.5 of {@link AiAgentService.execAgent}: heterogeneous-agent early
 * exit. Local CLI and external agents bypass the server-side LLM
 * pipeline — after topic + message creation we hand off to the device gateway
 * (desktop) or cloud sandbox, which will push events back via `heteroIngest` /
 * `heteroFinish` (amp / claude-code / codebuddy / codex / cursor / droid /
 * grok-build / kimi-code / opencode / pi / qoder / trae) or
 * `agentNotify.notify` (openclaw / hermes).
 *
 * Always returns a terminal {@link ExecAgentResult} — the caller's `execAgent`
 * returns it directly and never continues to the normal-agent stages.
 */
const dispatchHeteroAgentImpl = async (
  deps: HeteroDispatchDeps,
  ctx: ExecRunContext,
  input: HeteroDispatchInput,
): Promise<ExecAgentResult> => {
  const {
    agentConfig,
    appContext,
    assistantMessageId,
    canUseDevice,
    deviceAccessReason,
    parentMessageId,
    persistAgentId,
    prompt,
    resolvedAgentId,
    topicId,
    trigger,
    userMessageId,
  } = ctx;
  const {
    heteroType,
    heterogeneousProvider,
    hooks,
    maxSteps,
    operationTaskId,
    parentOperationId,
    pinnedHeterogeneousTopicModel,
    topicStartOwnerOperationId,
  } = input;

  const isRemoteHetero = isExternalAgentType(heteroType);
  const staticSteerCapability = getHeterogeneousAgentSteerCapability(heteroType);
  let resolvedLiveSteer: boolean | undefined =
    staticSteerCapability === 'supported'
      ? true
      : staticSteerCapability === 'unsupported'
        ? false
        : undefined;
  const onResolvedLiveSteer = (liveSteer: boolean) => {
    resolvedLiveSteer = liveSteer;
  };
  const { shareGate } = ctx;
  // A share visitor's run executes as the creator but streams only to the
  // visitor: the gateway registers the op under this id, the token it returns
  // is the visitor's, and `streamOwnerUserId` on the op metadata is what tells
  // the ingest/finish requests (other processes) to redact for a visitor.
  const shareStream = shareGate ? { streamOwnerUserId: shareGate.visitorUserId } : undefined;
  // Same structured shape as the built-in path (`op_{ts}_{agentId}_{topicId}_{rand}`)
  // so hetero ops aren't visually distinct bare nanoids in the trace/op tables.
  const operationId =
    input.reservedOperationId ?? `op_${Date.now()}_${resolvedAgentId}_${topicId}_${nanoid(8)}`;

  // Retain only public configuration dimensions. CLI args and API credentials must
  // never be copied into topic metadata or an inspector response. The receipt
  // reads the same provider and pin as the dispatched CLI args below.
  const runtimeConfig = {
    fields: resolveHeterogeneousRuntimeConfig(
      heterogeneousProvider ?? { type: heteroType },
      pinnedHeterogeneousTopicModel,
      input.pinnedHeterogeneousTopicSources ?? 'topic',
    ),
    operationId,
  };
  // The row records the model the CLI is told to run, not the Agent's chat model a
  // reservation (a Channel claim) was seeded with. A device default stays NULL until
  // heteroFinish backfills the model the run reported. No operation token carries a
  // model claim on this path, so the row may change before the token is minted.
  const runtimeModel = runtimeConfig.fields.find((field) => field.key === 'model')?.value;
  const operationModel =
    runtimeModel && runtimeModel !== HETEROGENEOUS_AGENT_DEFAULT_SELECTION ? runtimeModel : null;

  // Hooks belong to this operation's lifecycle. Persist their serializable
  // form on the durable operation row before dispatch; runningOperation below
  // remains a compatibility mirror for older terminal consumers.
  hookDispatcher.register(operationId, hooks ?? []);
  const serializedHooks = hookDispatcher.getSerializedHooks(operationId);

  // Persist a first-class agent_operations row for the hetero run. The id is
  // generated here (authoritative) and flows through to heteroIngest /
  // heteroFinish unchanged. Without this row the run is invisible to the
  // operation lifecycle: verify (ensureForOperation), repair (parent chain),
  // judge (op.model/provider) and tracing all key off it. The durable row is
  // also an authentication prerequisite: every callback
  // re-authorizes its operation token against this exact principal. Do not
  // mint a token or dispatch/spawn when persistence fails.
  const completionLifecycle = new CompletionLifecycle(deps.db, deps.userId, deps.workspaceId, {
    includeShareVisitor: deps.includeShareVisitor,
  });
  const operationPersisted = await traceHeteroStage('record_start', () =>
    completionLifecycle.recordStart({
      requireReservation: !!input.reservedOperationId,
      agentId: persistAgentId,
      appContext: { ...appContext, sourceMessageId: userMessageId },
      chatGroupId: appContext?.groupId ?? null,
      maxSteps,
      metadata: {
        _hooks: serializedHooks,
        // Read back by heteroIngest / heteroFinish, which run in other
        // requests and must scope to (and settle) the visitor's rows.
        ...(shareGate && {
          agentShareVisitor: { shareId: shareGate.shareId, visitorUserId: shareGate.visitorUserId },
        }),
        ...(input.apiKeyId && { apiKeyId: input.apiKeyId }),
        ...(input.oauthClientId && { clientId: input.oauthClientId }),
        assistantMessageId,
        heterogeneousRuntimeConfig: runtimeConfig,
        // GET /runs reads the pending caller tool calls only for such a run.
        ...(input.callerTools?.length && { heteroCallerTools: true }),
      },
      model: operationModel,
      operationId,
      parentOperationId,
      provider: heteroType,
      taskId: operationTaskId ?? null,
      threadId: appContext?.threadId ?? null,
      topicId,
      trigger,
    }),
  );
  if (!operationPersisted) {
    hookDispatcher.unregister(operationId);
    throw new Error('Failed to persist heterogeneous agent operation');
  }

  await traceHeteroStage('operation_created', async () => input.onOperationCreated?.(operationId));

  // Only a plain composer send may answer before its device dispatch; the flag
  // read overlaps the reads below and never rejects.
  const deferDispatchPromise = shouldDeferHeteroDispatch(
    {
      // A Task run and an isolation-thread child are settled by callers that
      // read the result, on top of what `execAgent` counts as orchestration.
      hasOrchestration: Boolean(
        input.hasOrchestration !== false ||
        parentOperationId ||
        topicStartOwnerOperationId ||
        appContext?.isolationThread ||
        operationTaskId ||
        input.reservedOperationId,
      ),
      trigger,
    },
    () => isDeferredHeteroDispatchEnabled(deps.userId),
  );

  // Four independent waits, overlapped:
  // - the verify plan: the builder runs elsewhere and this request ends once
  //   it is dispatched, so the plan has to be in place before the dispatch or
  //   the builder finds no criteria to file evidence against. It never throws,
  //   and neither the preparation nor the routing reads the plan;
  // - the run preparation: resume session, operation JWT, topic repos, GitHub
  //   token (sandbox runs only, so it waits for the routing), recovery
  //   history, sandbox placement, system contexts and the CLI request (the
  //   JWT is still minted only after the row above persisted);
  // - the routing: execution plans and device workspaces, reads only;
  // - the operation id on the reply placeholder, which has to land before the
  //   producer starts writing that row. Best-effort: it never throws.
  // A failure rethrows in this order, the order they used to run in.
  const routingPromise = traceHeteroStage('resolve_routing', () =>
    resolveHeteroRouting(deps, ctx, input),
  );
  const [, prepared, routing] = await settleInOrder([
    traceHeteroStage('wait_verify_plan', () => completionLifecycle.waitForVerifyPlan(operationId)),
    traceHeteroStage('prepare', () =>
      prepareHeteroRun(deps, ctx, input, operationId, {
        runsInSandbox: routingPromise.then(
          (resolved) => resolved.deviceHeteroPlan?.kind === 'sandbox',
          () => false,
        ),
      }),
    ),
    routingPromise,
    markRunPlaceholder(deps, { assistantMessageId, operationId }),
  ]);
  const {
    cliDeviceId,
    cliDeviceWorkspaceId,
    deviceAccessDenied,
    deviceHeteroPlan,
    remoteDeviceId,
    remoteDeviceUserId,
    remoteDeviceWorkspaceId,
    wakeableCliDevices,
  } = routing;

  const run: HeteroRun = {
    agentId: resolvedAgentId,
    assistantMessageId,
    operationId,
    topicId,
    userMessageId: userMessageId ?? parentMessageId ?? '',
  };

  // Register the run's lifecycle hooks so the hetero terminal path fires
  // onComplete/onError through the same `hookDispatcher` the normal LLM
  // runtime uses — driving the task lifecycle (onTopicComplete) and IM bot
  // completion callbacks uniformly. The hetero block returns before
  // AgentRuntimeService (which registers hooks for normal runs), so we do it
  // here. Local mode dispatches these in-memory handlers; queue mode delivers
  // the serialized webhooks persisted on the operation row above.
  // Seed topic.metadata.runningOperation so heteroIngest can validate the
  // operation, and so every terminal site (heteroFinish, agentNotify done,
  // dispatch failure) can re-fire the serialized hooks across a process
  // boundary in queue mode.
  const childOperation = {
    assistantMessageId,
    heteroType,
    ...(resolvedLiveSteer !== undefined && { liveSteer: resolvedLiveSteer }),
    ...(heterogeneousProvider?.authMode && {
      steerScope: { authMode: heterogeneousProvider.authMode },
    }),
    hooks: serializedHooks,
    startedAt: new Date().toISOString(),
    ...(isRemoteHetero && remoteDeviceId
      ? {
          deviceId: remoteDeviceId,
          deviceUserId: remoteDeviceUserId,
          deviceWorkspaceId: remoteDeviceWorkspaceId,
        }
      : cliDeviceId
        ? {
            deviceId: cliDeviceId,
            deviceUserId: deps.userId,
            deviceWorkspaceId: cliDeviceWorkspaceId,
          }
        : {}),
    operationId,
    orchestrationRole: appContext?.orchestrationRole,
    scope: appContext?.scope ?? undefined,
    threadId: appContext?.threadId ?? undefined,
  };
  // A sub-agent child is only in the marker while its parent's turn runs;
  // keep the device route on its own row for a Stop that comes later.
  if (appContext?.isolationThread && childOperation.deviceId) {
    await recordHeteroDeviceRoute(deps, operationId, {
      deviceId: childOperation.deviceId,
      deviceUserId: childOperation.deviceUserId,
      deviceWorkspaceId: childOperation.deviceWorkspaceId,
      heteroType,
    });
  }
  if (topicStartOwnerOperationId) {
    const attached = await traceHeteroStage('running_marker', () =>
      deps.topicModel.appendRunningOperationChild(
        topicId,
        topicStartOwnerOperationId,
        childOperation,
      ),
    );
    if (!attached) {
      const message = 'Group supervisor finished before this member could start.';
      // Same contract as `finalizeHeteroDispatchError`: read the hook before the
      // dispatch settles and unregisters it, so the caller learns whether this
      // failure was already announced to its own surfaces.
      const terminalReported = hookDispatcher.canDeliver(operationId, 'onComplete');
      await new CompletionLifecycle(deps.db, deps.userId, deps.workspaceId, {
        includeShareVisitor: deps.includeShareVisitor,
      }).completeOperation(
        {
          agentId: persistAgentId,
          assistantMessageId,
          error: { message, type: 'HeteroAgentRuntimeError' },
          operationId,
          orchestrationRole: appContext?.orchestrationRole,
          serializedHooks,
          topicId,
          userId: deps.userId,
        },
        'error',
      );
      return heteroErrorResult(run, { error: message, message, terminalReported });
    }
  } else if (appContext?.isolationThread && parentOperationId) {
    // Isolation-thread children (callAgent / callSubAgent) run on the
    // SPAWNER's topic and finish long before it does. heteroIngest and
    // heteroFinish both require this child's operationId to resolve via
    // topic.metadata.runningOperation (root or childOperations) — see
    // the comment above childOperation — or every streamed batch is
    // dropped as stale and the terminal onComplete hooks (including the
    // callAgent resume bridge) never fire. Nest under the parent's own
    // marker instead of claiming the topic-level root outright, so the
    // parent's marker survives for the rest of its still-running turn.
    const attachedToParent = await traceHeteroStage('running_marker', () =>
      deps.topicModel.appendRunningOperationChild(topicId, parentOperationId, childOperation),
    );
    if (!attachedToParent) {
      // Parent isn't (or is no longer) the topic's current root marker —
      // e.g. a nested isolation chain, or the parent already settled.
      // Fall back to claiming the marker directly so this child is still
      // discoverable by its own operationId, rather than permanently
      // unrecognized by heteroIngest/heteroFinish.
      await traceHeteroStage('running_marker', () =>
        deps.topicModel.updateMetadata(topicId, { runningOperation: childOperation }),
      );
    }
  } else if (!appContext?.isolationThread) {
    // The receipt previously had a separate projection write after this marker.
    // Store both together so a follow-up cannot install a new running operation
    // while retaining the previous operation's displayed configuration.
    // Task drawer follow-ups can omit taskId; receipt ownership is independent
    // of Task lifecycle association, while isolated children keep the root receipt.
    await traceHeteroStage('running_marker', () => {
      const metadata = { heteroRuntimeConfig: runtimeConfig, runningOperation: childOperation };
      return input.markTopicRunning && !appContext?.threadId
        ? deps.topicModel.updateMetadata(topicId, metadata, { status: 'running' })
        : deps.topicModel.updateMetadata(topicId, metadata);
    });
  }

  // Always persist operation metadata (userId/workspaceId) to the state
  // manager, not just for topic-owner-mirrored runs. `subAgentCallback`
  // (the QStash-delivered completion bridge for callAgent/callSubAgent
  // children) resolves `userId` from this same store to authorize
  // resuming the parent — without it, a hetero child spawned via
  // callAgent has no metadata row, the callback 401s, and the parent
  // operation is never resumed (stays parked until the inactivity
  // watchdog abandons it).
  const persistOperationMetadata = async (): Promise<boolean> => {
    try {
      await traceHeteroStage('operation_metadata', () =>
        createAgentStateManager().createOperationMetadata(operationId, {
          ...(topicStartOwnerOperationId && {
            mirrorToOperationId: topicStartOwnerOperationId,
          }),
          ...shareStream,
          userId: deps.userId,
          workspaceId: deps.workspaceId,
        }),
      );
      return true;
    } catch (err) {
      log('execAgent: failed to persist hetero operation metadata: %O', err);
      return false;
    }
  };

  if (agentConfig.agencyConfig?.heterogeneousProvider?.authMode === 'api') {
    return failHeteroDispatch(
      deps,
      run,
      {
        detail: HETEROGENEOUS_PROVIDER_BINDING_LOCAL_ONLY_ERROR,
        message: 'Provider-bound heterogeneous agents do not support this execution target',
      },
      {
        error: HETEROGENEOUS_PROVIDER_BINDING_LOCAL_ONLY_ERROR,
        message: 'Heterogeneous agent provider binding requires Desktop local execution',
      },
    );
  }

  // Only Claude Code can be held to the caller's tools: Qoder has no switch for
  // its own, and every other runtime would run without them.
  const callerToolsRequested = !!input.callerTools?.length || input.builtinTools === 'none';
  const callerToolRefusal =
    prepared.callerToolConflict ??
    (callerToolsRequested && heteroType !== 'claude-code'
      ? `Caller tools and builtinTools 'none' are not supported on ${heteroType} agents yet`
      : undefined) ??
    (input.callerTools?.length && !(await redisService.heteroCallerTools.available())
      ? 'Caller tools need Redis, which this server does not have'
      : undefined);
  if (callerToolRefusal) {
    return failHeteroDispatch(
      deps,
      run,
      { detail: callerToolRefusal, message: callerToolRefusal },
      { error: callerToolRefusal, message: callerToolRefusal },
    );
  }

  if (isRemoteHetero && agentConfig.agencyConfig?.heterogeneousProvider?.delivery === 'inbox') {
    const failure = await traceHeteroStage('platform_dispatch', () =>
      queueToExternalInbox(deps, run, {
        channel: ctx.trigger === 'channel' && input.reservedOperationId === run.operationId,
        heteroType,
        marker: childOperation,
        persistOperationMetadata: async () => {
          await persistOperationMetadata();
        },
        prompt,
        topicStartOwnerOperationId,
      }),
    );
    if (failure) return failure;
  } else if (isRemoteHetero) {
    const failure = await traceHeteroStage('platform_dispatch', () =>
      dispatchToPlatformDevice(deps, run, {
        agentConfig,
        canUseDevice,
        channel: ctx.trigger === 'channel' && input.reservedOperationId === run.operationId,
        deviceAccessReason,
        heteroType,
        persistOperationMetadata: async () => {
          await persistOperationMetadata();
        },
        prompt,
        remoteDeviceId,
        remoteDeviceUserId,
        remoteDeviceWorkspaceId,
        topicStartOwnerOperationId,
      }),
    );
    if (failure) return failure;
  } else {
    // Local CLI hetero (Amp / Claude Code / Codex / Kimi Code / OpenCode /
    // Pi / Qoder) — fork between device dispatch and cloud sandbox via the
    // shared execution plan:
    //   - requestedDeviceId (topic-level override) always wins
    //   - executionTarget 'device' → dispatch to boundDeviceId (errors if unset)
    //   - executionTarget 'local' + boundDeviceId (desktop sync opened on web)
    //     → dispatch to that device
    //   - everything else ('sandbox' / unbound 'local' / 'none' / unset) → cloud
    //     sandbox when the provider supports it; Amp and OpenCode remain
    //     unrouted because they require a local or connected device
    // `onlineDeviceIds` is intentionally omitted: hetero dispatch trusts
    // the binding and fails loudly at the gateway if the device is offline.
    // `canUseDevice` degrades device-capable targets to the sandbox when
    // available, or leaves device-only providers unrouted, for denied
    // senders (e.g. external bot users). Without this a synced local/device
    // binding would let them run on the owner's machine.

    // Register the op with the agent-gateway DO before dispatch, mirroring
    // the remote-hetero branch above. Local CLI hetero (claude-code / codex)
    // streams back via heteroIngest, which forwards live events the DO can
    // relay even without an init — so the FIRST run renders fine. But a later
    // `reconnectToGatewayOperation` (task topic drawer open / page reload)
    // sends a `resume` that asks the DO for the op's status; with no session
    // record the DO answers terminal, the client fires `session_complete`,
    // and `onSessionComplete` clears `topic.metadata.runningOperation`. The
    // still-running CC's next heteroIngest batch then hits
    // StaleHeteroOperationError and is silently dropped — the agent appears
    // to stop the moment the window is opened. Seeding the init keeps the DO
    // reporting `running`, so resume stays connected and keeps streaming.
    // Best-effort: a stream-manager/Redis failure must never block dispatch —
    // the init only powers reconnect, not the run. `createStreamEventManager`
    // probes Redis synchronously, so guard construction too, not just publish.
    // A share run's stream owner and redaction live only in this metadata: a
    // later heteroIngest worker reads them back, and without them it would
    // publish the creator's unredacted stream. So a share run that cannot
    // persist them does not dispatch.
    const metadataPersisted = await persistOperationMetadata();
    if (shareGate && !metadataPersisted) {
      const message = 'Share run metadata could not be persisted';
      return failHeteroDispatch(
        deps,
        run,
        { detail: message, errorType: ChatErrorType.ServerAgentRuntimeError, message },
        { error: ChatErrorType.ServerAgentRuntimeError, message },
      );
    }
    try {
      await traceHeteroStage('stream_init', () =>
        createStreamEventManager().publishAgentRuntimeInit(operationId, {
          agentId: resolvedAgentId,
          assistantMessageId,
          heteroType,
          mirrorToOperationId: topicStartOwnerOperationId,
          ...shareStream,
          topicId,
          userId: deps.userId,
        }),
      );
    } catch (err) {
      log('execAgent: failed to init stream for local hetero: %O', err);
    }

    const heteroPlan = deviceHeteroPlan!;
    if (
      callerToolsRequested &&
      heteroPlan.kind !== 'device' &&
      heteroPlan.kind !== 'device-wakeable'
    ) {
      const detail = 'Caller tools need an online device to run this agent on';
      return failHeteroDispatch(
        deps,
        run,
        { detail, message: detail },
        { error: detail, message: detail },
      );
    }
    // `setupTurn` already refused a share run whose device is not online; this
    // keeps the sandbox (creator JWT + GitHub token in a box the visitor's
    // prompt controls) out of reach even if routing changed in between.
    if (shareGate && heteroPlan.kind !== 'device' && heteroPlan.kind !== 'device-wakeable') {
      return failHeteroDispatch(
        deps,
        run,
        {
          detail: ChatErrorType.ShareHeteroDeviceUnavailable,
          errorType: ChatErrorType.ShareHeteroDeviceUnavailable,
          message: ChatErrorType.ShareHeteroDeviceUnavailable,
        },
        {
          error: ChatErrorType.ShareHeteroDeviceUnavailable,
          message: ChatErrorType.ShareHeteroDeviceUnavailable,
        },
      );
    }
    const cliDispatchParams = {
      agentConfig,
      appContext,
      cliDeviceWorkspaceId,
      heteroType,
      heterogeneousProvider,
      prepared,
    };
    let failure: ExecAgentResult | undefined;
    // Brain-Hand separation: when the deployment assigns an isolated hidden
    // Brain node, dispatch the CLI to the Brain (`lh device exec` mode for any
    // local provider, or legacy `lobe_cc` MCP proxy for Claude Code).
    // Only forward a topic's recorded `heteroRunAccount` when it belongs to
    // the current execution target (`cliDeviceId ?? '__agent__'`), so moving a
    // topic to another device never carries over a stale per-device override
    // (such as `device-login`) ahead of the agent's pinned coding plan.
    const topicRunAccount = prepared.topic?.metadata?.heteroRunAccount;
    const topicRunAccountTarget = cliDeviceId ?? '__agent__';
    const topicAccountId =
      topicRunAccount?.deviceId === topicRunAccountTarget && topicRunAccount.accountId
        ? topicRunAccount.accountId
        : undefined;
    const brainRoute =
      !callerToolsRequested && !shareGate
        ? await traceHeteroStage('resolve_brain_route', () =>
            resolveHeteroBrainRoute({
              ...(topicAccountId && { accountId: topicAccountId }),
              agentId: resolvedAgentId,
              agentType: heteroType,
              ...(cliDeviceId && { handDeviceId: cliDeviceId }),
              operationId,
              userId: deps.userId,
              ...(deps.workspaceId && { workspaceId: deps.workspaceId }),
            }),
          )
        : undefined;

    if (brainRoute) {
      const wakeableHandDevice =
        heteroPlan.kind === 'device-wakeable'
          ? wakeableCliDevices.find((device) => device.deviceId === heteroPlan.deviceId)
          : undefined;
      failure = await traceHeteroStage('brain_hand_dispatch', () =>
        dispatchBrainHandRun(deps, run, {
          agentConfig,
          appContext,
          brainRoute,
          cliDeviceWorkspaceId,
          handPlan: heteroPlan,
          heteroType,
          onResolvedLiveSteer,
          prepared,
          ...(wakeableHandDevice ? { wakeableHandDevice } : {}),
        }),
      );
    } else {
      switch (heteroPlan.kind) {
        case 'sandbox': {
          failure = await traceHeteroStage('sandbox_spawn', () =>
            spawnInCloudSandbox(deps, run, {
              deviceAccessDenied,
              disabledCredentialKeys: agentConfig.chatConfig?.disabledCredentialKeys,
              heteroType,
              heterogeneousProvider,
              onResolvedLiveSteer,
              prepared,
            }),
          );
          break;
        }
        case 'device-wakeable': {
          // Wakes the device and dispatches after the response, once it is
          // online (or when the wait times out, through the offline handling).
          failure = await traceHeteroStage('waking_device_dispatch', () =>
            dispatchToWakingCliDevice(deps, run, {
              ...cliDispatchParams,
              device: wakeableCliDevices.find((device) => device.deviceId === heteroPlan.deviceId)!,
              heteroPlan,
              onResolvedLiveSteer,
            }),
          );
          break;
        }
        case 'device': {
          // Behind `agent_deferred_hetero_dispatch` a plain chat send answers
          // now and the device steps run after the response.
          if (await deferDispatchPromise) {
            deferCliDeviceDispatch(deps, run, { ...cliDispatchParams, heteroPlan });
            break;
          }
          failure = await traceHeteroStage('device_dispatch', () =>
            dispatchToCliDevice(deps, run, {
              ...cliDispatchParams,
              heteroPlan,
              onResolvedLiveSteer,
            }),
          );
          break;
        }
        default: {
          failure = await traceHeteroStage('device_dispatch', () =>
            dispatchToCliDevice(deps, run, {
              ...cliDispatchParams,
              heteroPlan,
              onResolvedLiveSteer,
            }),
          );
        }
      }
    }
    if (failure) return failure;
  }

  let gatewayToken: string | undefined;
  if (!deps.withholdGatewayToken) {
    try {
      gatewayToken = await traceHeteroStage('sign_gateway_token', () =>
        signUserJWT(shareGate?.visitorUserId ?? deps.userId),
      );
    } catch {
      // non-critical
    }
  }

  return {
    agentId: resolvedAgentId,
    assistantMessageId,
    autoStarted: true,
    createdAt: new Date().toISOString(),
    heteroType,
    ...(resolvedLiveSteer !== undefined && { liveSteer: resolvedLiveSteer }),
    message: 'Hetero agent dispatched successfully',
    operationId,
    status: 'created',
    success: true,
    timestamp: new Date().toISOString(),
    token: gatewayToken,
    topicId,
    userMessageId: userMessageId ?? parentMessageId ?? '',
  };
};

/** Only opted-in unattended starts add startup rollback; other producers retain their behavior. */
export const dispatchHeteroAgent = async (
  deps: HeteroDispatchDeps,
  ctx: ExecRunContext,
  input: HeteroDispatchInput,
): Promise<ExecAgentResult> => {
  if (!input.markTopicRunning) return dispatchHeteroAgentImpl(deps, ctx, input);
  let createdOperationId: string | undefined;
  const settleFailedStart = async () => {
    if (!createdOperationId) return;
    try {
      await deps.topicModel.settleRunningOperation(ctx.topicId, createdOperationId, 'active');
    } catch (error) {
      console.error('[heteroDispatch] Failed to settle an opted-in startup', error);
    }
  };
  try {
    const result = await dispatchHeteroAgentImpl(deps, ctx, {
      ...input,
      onOperationCreated: async (operationId) => {
        createdOperationId = operationId;
        await input.onOperationCreated?.(operationId);
      },
    });
    if (result.error || !result.success) await settleFailedStart();
    return result;
  } catch (error) {
    await settleFailedStart();
    throw error;
  }
};
