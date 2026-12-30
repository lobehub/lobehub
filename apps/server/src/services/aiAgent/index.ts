import type { AgentState } from '@lobechat/agent-runtime';
import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import type { SandboxStorageClaim } from '@lobechat/builtin-tool-cloud-sandbox';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import type { LobeChatDatabase } from '@lobechat/database';
import type {
  AgentRunInitRequest,
  AgentSenderMetadata,
  CancelVirtualSubAgentParams,
  CancelVirtualSubAgentResult,
  ExecAgentResult,
  ExecGroupAgentParams,
  ExecGroupAgentResult,
  ExecSubAgentParams,
  ExecSubAgentResult,
  ExecVirtualSubAgentParams,
  FollowUpBehavior,
  ScheduleAgentRunResult,
} from '@lobechat/types';
import {
  agentShareFileAccessScope,
  ordinaryFileAccessScope,
  RequestTrigger,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { sql } from 'drizzle-orm';

import { isShareRunStillAuthorized } from '@/business/server/agent-share/runtime';
import { AgentModel } from '@/database/models/agent';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { ChatGroupModel } from '@/database/models/chatGroup';
import { ConnectorModel } from '@/database/models/connector';
import { ConnectorToolModel } from '@/database/models/connectorTool';
import { DeviceModel } from '@/database/models/device';
import { MessageModel } from '@/database/models/message';
import { PluginModel } from '@/database/models/plugin';
import { TaskModel } from '@/database/models/task';
import { ThreadModel } from '@/database/models/thread';
import { TopicModel } from '@/database/models/topic';
import { UserModel } from '@/database/models/user';
import { TopicRepository } from '@/database/repositories/topic';
import { branchHead } from '@/database/utils/turnBranch';
import { createStreamEventManager } from '@/server/modules/AgentRuntime/factory';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { AgentService } from '@/server/services/agent';
import { AgentDocumentsService } from '@/server/services/agentDocuments';
import type {
  AgentExecutionParams,
  AgentExecutionResult,
  AgentRuntimeServiceOptions,
  AgentStepContinuation,
  DeferredMessagePatch,
  SubAgentBridgeParams,
} from '@/server/services/agentRuntime';
import { AgentRuntimeService } from '@/server/services/agentRuntime';
import { throwIfAborted } from '@/server/services/agentRuntime/abort';
import {
  completeDeferredShell,
  type CompleteDeferredShellOutcome,
  type CompleteDeferredShellParams,
} from '@/server/services/agentRuntime/AgentRuntimeService/asyncShellResult';
import type {
  ExecGroupMemberParams,
  ExecGroupMemberResult,
  GroupActionMemberBridgeParams,
} from '@/server/services/agentRuntime/types';
import { ComposioService } from '@/server/services/composio';
import { DocumentService } from '@/server/services/document';
import { concernsGo } from '@/server/services/goAgentRuntime/nextEngine';
import {
  listWaitingTurns,
  resumeWaitingTurn,
} from '@/server/services/goAgentRuntime/turn/clientWaits';
import { decideByRun } from '@/server/services/goAgentRuntime/turn/decide';
import { isTurn } from '@/server/services/goAgentRuntime/turn/identity';
import { endLeftTurn, handOverLeftTurn } from '@/server/services/goAgentRuntime/turn/leftTurn';
import { isGoReachable } from '@/server/services/goAgentRuntime/turn/reach';
import { turnServices } from '@/server/services/goAgentRuntime/turn/services';
import { MarketService } from '@/server/services/market';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';

import {
  type BackgroundSubAgentResult,
  deliverBackgroundSubAgentResults,
} from './backgroundSubAgentDelivery';
import { resolveForegroundInterventionConfig } from './foregroundIntervention';
import { createGraphAwareAgentFactory } from './helpers/agentFactory';
import { InterventionController } from './intervention/InterventionController';
import type { ApprovalClaimState } from './pipeline/approvalResume';
import { runDeferredOperationInit } from './pipeline/deferredInit';
import { execAgentTurn, type ExecAgentTurnDeps } from './pipeline/execTurn';
import {
  createGroupMemberApprovalDeps,
  rearmGroupMemberDeadline,
  resolveGroupMemberApprovalContinuation,
} from './pipeline/groupMemberApproval';
import { resolveNewThread } from './pipeline/newThread';
import { createGroupAgentTopic, type PrecreatedTopicDeps } from './pipeline/precreatedTopic';
import { resolveRunEngine, type RunEngine, startsReservedOnGo } from './pipeline/runEngine';
import { releaseUnstartedRunFee, type RunFeeClaim } from './pipeline/runFee';
import { releaseUnstartedRunSlot, type RunSlotClaim } from './pipeline/runSlot';
import { scheduleAgentRun } from './pipeline/scheduleAgentRun';
import { signStreamToken } from './pipeline/streamToken';
import { retireLiveRun, runWithTopicStart, type TopicStartDeps } from './pipeline/topicStart';
import { bindTopicWorkingDirectory } from './pipeline/topicWorkingDirectory';
import { createRunFacts, type RunFacts } from './runFacts';
import { resolveAgentSenderFromOperation } from './sourceAttribution';
import { startQueuedFollowUp } from './steerQueue';
import { injectQueuedFollowUp } from './steerQueue/inject';
import { findOwnLiveRuns, isRunAlive } from './steerQueue/liveRuns';
import { queueSubAgentSteer } from './steerQueue/subAgent';
import type { SubAgentLlmRelayRequest } from './subAgentLlmRelay';
import { closeSubAgentLlmRelay, openSubAgentLlmRelay } from './subAgentLlmRelay';
import type { SubAgentRunDeps, TurnChild } from './subAgentRuns';
import {
  armSubAgentTimeout,
  cancelSubAgentThreadRun,
  execAgentMember,
  execAgentThreadRun,
  execIsolatedAgentMember,
  subAgentStopMs,
} from './subAgentRuns';
import type { InternalExecAgentParams } from './types';

const log = debug('lobe-server:ai-agent-service');

/**
 * AI Agent Service
 *
 * Encapsulates agent execution logic that can be triggered via:
 * - tRPC router (aiAgent.execAgent)
 * - REST API endpoint (/api/agent)
 * - Cron jobs / scheduled tasks
 */
export class AiAgentService {
  private readonly userId: string;
  private readonly db: LobeChatDatabase;
  private readonly agentDocumentsService: AgentDocumentsService;
  private readonly agentModel: AgentModel;
  private readonly agentOperationModel: AgentOperationModel;
  private readonly agentService: AgentService;
  private readonly messageModel: MessageModel;
  private readonly connectorModel: ConnectorModel;
  private readonly connectorToolModel: ConnectorToolModel;
  private readonly pluginModel: PluginModel;
  private readonly taskModel: TaskModel;
  private readonly threadModel: ThreadModel;
  private readonly topicModel: TopicModel;
  private readonly agentRuntimeService: AgentRuntimeService;
  private readonly interventionController: InterventionController;
  private _marketService?: MarketService;
  private readonly composioService: ComposioService;

  private readonly workspaceId?: string;
  private readonly userSettingsSeed?: {
    settings: Awaited<ReturnType<UserModel['getUserSettings']>>;
  };
  /**
   * When the caller authenticated with a restricted API key, the unrestricted
   * user JWT minted for gateway WebSocket auth must not be handed back — it
   * passes `oidcAuth` as non-API-key auth and would bypass the scope guard
   * entirely.
   */
  private readonly withholdGatewayToken: boolean;

  constructor(
    db: LobeChatDatabase,
    userId: string,
    options?: {
      /**
       * Opt IN to agent-share visitor rows for the models this service (and
       * the {@link AgentRuntimeService} it constructs) owns. Reserved for
       * share-runtime entry points that drive a visitor turn under the
       * creator's `userId` (`share.ownerId`). Defaults to false; ordinary
       * creator-facing entry points get the visitor exclusion for free.
       */
      includeShareVisitor?: boolean;
      marketAccessToken?: string;
      runtimeOptions?: AgentRuntimeServiceOptions;
      /**
       * This user's settings row as the request read it for the market token.
       * Successful reads only; a turn's fact reader seeds its settings from
       * it instead of reading the row again.
       */
      userSettingsSeed?: { settings: Awaited<ReturnType<UserModel['getUserSettings']>> };
      withholdGatewayToken?: boolean;
      workspaceId?: string;
    },
  ) {
    this.userId = userId;
    this.db = db;
    this.userSettingsSeed = options?.userSettingsSeed;
    this.workspaceId = options?.workspaceId;
    this.withholdGatewayToken = options?.withholdGatewayToken ?? false;
    const wsId = this.workspaceId;
    const includeShareVisitor = options?.includeShareVisitor ?? false;
    const messageModelOptions = { includeShareVisitor };
    const topicModelOptions = { includeShareVisitor };
    this.agentDocumentsService = new AgentDocumentsService(db, userId, wsId);
    this.agentModel = new AgentModel(db, userId, wsId);
    this.agentOperationModel = new AgentOperationModel(db, userId, wsId);
    this.agentService = new AgentService(db, userId, wsId);
    this.messageModel = new MessageModel(db, userId, wsId, undefined, messageModelOptions);
    this.connectorModel = new ConnectorModel(db, userId, wsId);
    this.connectorToolModel = new ConnectorToolModel(db, userId, wsId, { agentRun: true });
    this.pluginModel = new PluginModel(db, userId, wsId);
    this.taskModel = new TaskModel(db, userId, wsId);
    this.threadModel = new ThreadModel(db, userId, wsId);
    this.topicModel = new TopicModel(db, userId, wsId, undefined, topicModelOptions);
    this.agentRuntimeService = new AgentRuntimeService(db, userId, {
      ...options?.runtimeOptions,
      includeShareVisitor,
      agentFactory: createGraphAwareAgentFactory(options?.runtimeOptions?.agentFactory),
      // ── Runtime delegate ─────────────────────────────────────────────────
      // Operations the runtime delegates back UP to this layer. The dependency
      // arrow is one-way (AiAgentService → AgentRuntimeService), so the runtime
      // can't import us; instead we hand it the callbacks it needs to trigger
      // high-level pipelines mid-step. See AgentRuntimeDelegate. New high-level
      // capabilities the runtime calls into go in this `delegate` object.
      //
      // Arrow fields are auto-bound, so no `.bind(this)`.
      delegate: {
        cancelVirtualSubAgent: this.cancelVirtualSubAgent,
        deliverBackgroundSubAgentResults: this.deliverBackgroundSubAgentResults,
        execSubAgent: this.execSubAgent,
        execVirtualSubAgent: this.execVirtualSubAgent,
        execGroupMember: this.execGroupMember,
        injectQueuedFollowUp: this.injectQueuedFollowUp,
        runDeferredInit: this.runDeferredInit,
        startQueuedFollowUp: this.startQueuedFollowUp,
        verifyShareRunStillAuthorized: this.verifyShareRunStillAuthorized,
      },
      workspaceId: wsId,
    });

    // marketService is used for creds, sandbox, skills etc.
    // Read accessToken from DB; if options.marketAccessToken is provided, use it as override.
    if (options?.marketAccessToken) {
      this._marketService = new MarketService({
        accessToken: options.marketAccessToken,
        userInfo: { userId },
      });
    }
    this.composioService = new ComposioService({ db, userId, workspaceId: wsId });
    this.interventionController = new InterventionController({
      agentOperationModel: this.agentOperationModel,
      agentRuntimeService: this.agentRuntimeService,
      db: this.db,
      messageModel: this.messageModel,
      resolveDeviceWorkspaceId: (deviceId) => this.resolveDeviceWorkspaceId(deviceId),
      threadModel: this.threadModel,
      topicModel: this.topicModel,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
  }

  /** Shared dependency bundle for the thread-run helpers in `subAgentRuns.ts`. */
  private get subAgentRunDeps(): SubAgentRunDeps {
    return {
      agentOperationModel: this.agentOperationModel,
      agentRuntimeService: this.agentRuntimeService,
      execAgent: (p) => this.execAgent(p),
      messageModel: this.messageModel,
      queueSubAgentSteer: (p) =>
        queueSubAgentSteer({ db: this.db, userId: this.userId, workspaceId: this.workspaceId }, p),
      threadModel: this.threadModel,
      userId: this.userId,
    };
  }

  /** The token of a run for whoever sent the request. See `pipeline/streamToken`. */
  signStreamToken(visitorUserId?: string): Promise<string | undefined> {
    const { userId, withholdGatewayToken } = this;
    return signStreamToken({ userId, withholdGatewayToken }, visitorUserId);
  }

  /** Dependency bundle for one turn of `execAgent` (`pipeline/execTurn.ts`). */
  get execAgentTurnDeps(): ExecAgentTurnDeps {
    return {
      agentDocumentsService: this.agentDocumentsService,
      agentModel: this.agentModel,
      agentOperationModel: this.agentOperationModel,
      agentRuntimeService: this.agentRuntimeService,
      composioService: this.composioService,
      connectorModel: this.connectorModel,
      connectorToolModel: this.connectorToolModel,
      db: this.db,
      getMarketService: (runFacts, options) => this.getMarketService(runFacts, options),
      messageModel: this.messageModel,
      pluginModel: this.pluginModel,
      resolveAgentConfigOrThrow: (id, runFacts) => this.resolveAgentConfigOrThrow(id, runFacts),
      resolveDeviceWorkspaceId: (deviceId) => this.resolveDeviceWorkspaceId(deviceId),
      resolveOperationTaskId: (id) => this.resolveOperationTaskId(id),
      resolveSourceAgentSnapshot: (agentId, sourceOperationId) =>
        this.resolveSourceAgentSnapshot(agentId, sourceOperationId),
      retireLiveRun: (params, runFacts, mayStop) =>
        retireLiveRun({ ...this.topicStartDeps, mayStop, runFacts }, params),
      retirePendingApprovalOperation: (opId) => this.retirePendingApprovalOperation(opId),
      topicModel: this.topicModel,
      userId: this.userId,
      withholdGatewayToken: this.withholdGatewayToken,
      workspaceId: this.workspaceId,
    };
  }

  /** Dependency bundle for the topic-start stage in `pipeline/topicStart.ts`. */
  private get topicStartDeps(): TopicStartDeps {
    return {
      agentOperationModel: this.agentOperationModel,
      agentRuntimeService: this.agentRuntimeService,
      findOwnLiveRuns: (scope) =>
        findOwnLiveRuns({ db: this.db, workspaceId: this.workspaceId }, scope),
      interruptTask: (p) => this.interruptTask(p),
      isGoReachable,
      isRunAlive: (operationId) =>
        isRunAlive({ db: this.db, workspaceId: this.workspaceId }, this.userId, operationId),
      endLeftTurn: async (turnId, how) => {
        await (how === 'answered' ? handOverLeftTurn : endLeftTurn)(this.db, turnId);
      },
      readBranchTurn: async ({ threadId, topicId }) => {
        const owner = { userId: this.userId, workspaceId: this.workspaceId };
        return (await branchHead(this.db, owner, topicId, threadId))?.activeTurnId ?? undefined;
      },
      topicModel: this.topicModel,
      userId: this.userId,
      workspaceId: this.workspaceId,
    };
  }

  private async getMarketService(
    runFacts?: RunFacts,
    options?: { sandboxStorage: SandboxStorageClaim },
  ): Promise<MarketService> {
    if (!options && this._marketService) return this._marketService;

    // The turn's fact reader already holds this row when a run is underway
    // (`execAgent` asks it for the memory / timezone settings too); callers
    // outside a run read it themselves.
    // Non-fatal either way — MarketService falls back to trustedClientToken.
    const settings = await (
      runFacts ? runFacts.userSettings() : new UserModel(this.db, this.userId).getUserSettings()
    ).catch(() => undefined);
    const accessToken = (settings?.market as any)?.accessToken;

    // A sandbox-workspace claim is signed into the trust token, so a service
    // carrying one is built for that run and kept out of the shared cache.
    if (options) {
      return new MarketService({
        accessToken,
        userInfo: {
          sandboxStorage: options.sandboxStorage,
          userId: this.userId,
          // The claim resolves against the workspace's mirrored organization,
          // not the member's personal account, so the scope has to travel with it.
          workspaceId: this.workspaceId,
        },
      });
    }

    this._marketService = new MarketService({
      accessToken,
      userInfo: { userId: this.userId },
    });
    return this._marketService;
  }

  private async resolveOperationTaskId(
    idOrIdentifier?: string | null,
  ): Promise<string | undefined> {
    if (!idOrIdentifier) return;

    // Task detail routes use human-readable identifiers such as `T-1`, while
    // operation runtimes store this value in FK-backed records.
    const task = await this.taskModel.resolve(idOrIdentifier);
    return task?.id;
  }

  /**
   * If `deviceId` is a device enrolled into the caller's current workspace,
   * return that workspaceId so device-gateway calls route to the
   * `workspace:<id>` principal. Returns undefined for a personal device (or no
   * workspace context), keeping the personal path byte-identical.
   */
  private async resolveDeviceWorkspaceId(
    deviceId: string | undefined,
  ): Promise<string | undefined> {
    if (!deviceId || !this.workspaceId) return undefined;
    const row = await new DeviceModel(
      this.db,
      this.userId,
      this.workspaceId,
    ).findWorkspaceDeviceById(deviceId);
    return row ? this.workspaceId : undefined;
  }

  /**
   * Execute a single agent step against this service's runtime.
   *
   * Delegates to the internal AgentRuntimeService, which is already wired with
   * the agent-invocation fork callbacks. The QStash step worker drives stepping
   * through here so `lobe-agent.callSubAgent` can fork virtual sub-agents —
   * building a bare runtime there would lose the callback and fail with
   * SUB_AGENT_UNAVAILABLE.
   */
  executeStep(params: AgentExecutionParams): Promise<AgentExecutionResult> {
    return this.agentRuntimeService.executeStep(params);
  }

  /**
   * Whether someone already asked this run to stop. The run may still be
   * finishing its current step, so its row can read `running` for a moment.
   */
  isOperationInterrupted(operationId: string): Promise<boolean> {
    return this.agentRuntimeService.isOperationInterrupted(operationId);
  }

  /** Continue a run parked in `waiting_for_client` (see AgentRuntimeService). */
  async resumeFromClientLlmWait(
    params: Parameters<AgentRuntimeService['resumeFromClientLlmWait']>[0],
  ): ReturnType<AgentRuntimeService['resumeFromClientLlmWait']> {
    const { llmExecutor, operationId } = params;
    if (isTurn(operationId)) {
      if (!llmExecutor || !readGoAgentRuntimeDeployment()) return { resumed: false };
      const caller = { userId: this.userId, workspaceId: this.workspaceId };
      return resumeWaitingTurn(turnServices(this.db), caller, { llmExecutor, operationId });
    }
    return this.agentRuntimeService.resumeFromClientLlmWait(params);
  }

  /** Runs of this user parked in `waiting_for_client`. */
  async listClientLlmWaits(
    providers?: string[],
    /** The client asked for hears nothing of the calls of the Go engine. */
    withoutGo = false,
  ): ReturnType<AgentRuntimeService['listClientLlmWaits']> {
    const runs = this.agentRuntimeService.listClientLlmWaits(providers);
    if (withoutGo || !readGoAgentRuntimeDeployment()) return runs;
    const caller = { userId: this.userId, workspaceId: this.workspaceId };
    return [...(await runs), ...(await listWaitingTurns(this.db, caller, providers))];
  }

  /** Mint a lock owner that spans a whole inline step loop. */
  createOperationLockOwner(operationId: string): string {
    return this.agentRuntimeService.createOperationLockOwner(operationId);
  }

  /**
   * Publish a step that an inline loop deferred instead of running, after the
   * message patch its previous step left unpublished.
   */
  scheduleContinuation(
    continuation: AgentStepContinuation,
    deferredMessagePatch?: DeferredMessagePatch,
  ): Promise<void> {
    return this.agentRuntimeService.scheduleContinuation(continuation, deferredMessagePatch);
  }

  /** Release a lock retained across an inline step loop. */
  releaseOperationLock(operationId: string, stepLockOwner: string): Promise<void> {
    return this.agentRuntimeService.releaseOperationLock(operationId, stepLockOwner);
  }

  /**
   * Run the sub-agent completion bridge against this service's runtime.
   *
   * Same rationale as `executeStep`: the QStash `subagent-callback` webhook
   * drives the bridge through here so the runtime's models stay
   * workspace-scoped — a bare AgentRuntimeService would be personal-scoped
   * and the tool-message backfill / resume barrier could miss
   * workspace-scoped rows.
   */
  completeSubAgentBridge(params: SubAgentBridgeParams): Promise<boolean> {
    return this.agentRuntimeService.completeSubAgentBridge(params);
  }

  /**
   * Finish a shell command that outlived its tool call.
   *
   * Driven by `/api/agent/tool-result` when the gateway forwards a device's
   * late `deferred` result. Routed through the AiAgentService like the other
   * bridges so the placeholder backfill and the resume barrier stay
   * workspace-scoped.
   */
  completeDeferredShell(
    params: CompleteDeferredShellParams,
  ): Promise<CompleteDeferredShellOutcome> {
    return completeDeferredShell(
      {
        archiveResult: async ({ maxLength, ...input }) =>
          (
            await archiveToolResultIfNeeded({
              ...input,
              identifier: LocalSystemIdentifier,
              limit: maxLength,
              serverDB: this.db,
              userId: this.userId,
            })
          ).content,
        // The parked step never returned through `ServerToolTransport`, so this
        // is the only place an `afterToolCall` policy can see its answer.
        checkDeferredShellWait: (operationId, toolCallId) =>
          this.agentRuntimeService.checkDeferredShellWait(operationId, toolCallId),
        controlCompletedToolResult: (input) =>
          this.agentRuntimeService.controlCompletedToolResult(input),
        findParkedToolMessageId: (operationId, toolCallId) =>
          this.agentRuntimeService.findParkedToolMessageId(operationId, toolCallId),
        messageModel: this.messageModel,
        tryResumeParentFromAsyncTool: (resumeParams, options) =>
          this.agentRuntimeService.tryResumeParentFromAsyncTool(resumeParams, options),
      },
      params,
    );
  }

  /**
   * Group-action member completion bridge entry point — driven by the QStash
   * `group-member-callback` webhook (queue mode). Forwards to the workspace-scoped
   * runtime so the member-anchor backfill + K=N barrier + resume/finish read the
   * same workspace rows. See `AgentRuntimeService.completeGroupActionMember`.
   */
  completeGroupActionMember(params: GroupActionMemberBridgeParams): Promise<boolean> {
    return this.agentRuntimeService.completeGroupActionMember(params);
  }

  /**
   * Resolve an agent by id or slug, with default config merged.
   *
   * Builtin agents (inbox / page / task / self-iteration slugs) may be addressed
   * purely by slug before a row exists — e.g. background self-iteration runs
   * dispatched via `execAgent({ slug })`. Lazily materialize the virtual row from
   * the builtin registry (mirrors the inbox/task `getBuiltinAgent` path) and
   * re-resolve. No-op for ordinary agent ids (getBuiltinAgent returns null).
   */
  private async resolveAgentConfigOrThrow(
    identifier: string,
    runFacts?: Pick<RunFacts, 'userSettings'>,
  ) {
    let agentConfig = await this.agentService.getAgentConfig(identifier, runFacts);
    if (!agentConfig && (Object.values(BUILTIN_AGENT_SLUGS) as string[]).includes(identifier)) {
      await this.agentModel.getBuiltinAgent(identifier);
      agentConfig = await this.agentService.getAgentConfig(identifier, runFacts);
    }
    if (!agentConfig) {
      // `agentService.getAgentConfig` already routes through `AgentModel`'s
      // workspace + visibility ownership predicate, so a cross-user private
      // agent resolves to null here. Surface that as NOT_FOUND (not a generic
      // 500) so callers — chat, bot, cron task, sub-agent, REST — return a
      // uniform 404 and we never leak whether the id exists for another user.
      throw new TRPCError({ code: 'NOT_FOUND', message: `Agent not found: ${identifier}` });
    }

    return agentConfig;
  }

  /** Deps shared by every pre-created topic, so its snapshot matches `setupTurn`'s. */
  private precreatedTopicDeps(): PrecreatedTopicDeps {
    return {
      db: this.db,
      resolveAgentConfigOrThrow: (id) => this.resolveAgentConfigOrThrow(id),
      userId: this.userId,
      workspaceId: this.workspaceId,
    };
  }

  /** Defer an agent run to a future time. See `pipeline/scheduleAgentRun`. */
  scheduleAgentRun(
    params: Parameters<typeof scheduleAgentRun>[1],
  ): Promise<ScheduleAgentRunResult> {
    return scheduleAgentRun(
      {
        ...this.precreatedTopicDeps(),
        messageModel: this.messageModel,
        topicModel: this.topicModel,
      },
      params,
    );
  }

  /**
   * Execute agent with just a prompt
   *
   * This is a simplified API that requires agent identifier (id or slug) and prompt.
   * All necessary data (agent config, tools, messages) will be fetched from the database.
   *
   * Architecture:
   * execAgent({ agentId | slug, prompt })
   *   → AgentModel.getAgentConfig(idOrSlug)
   *   → ServerMechaModule.AgentToolsEngine(config)
   *   → ServerMechaModule.ContextEngineering(input, config, messages)
   *   → AgentRuntimeService.createOperation(...)
   */
  async execAgent(inputParams: InternalExecAgentParams): Promise<ExecAgentResult> {
    // A turn of the Go engine goes on by itself, so no run starts for a decision.
    const decided = await decideByRun(
      {
        messageModel: this.messageModel,
        services: () => turnServices(this.db),
        userId: this.userId,
        workspaceId: this.workspaceId,
      },
      inputParams,
    );
    if (decided)
      return {
        ...decided,
        token: await this.signStreamToken(inputParams.shareGate?.visitorUserId),
      };

    // An approval on a group member's tool continues that member, not the
    // conversation's supervisor (see `resolveGroupMemberApprovalContinuation`).
    const memberContinuation = await resolveGroupMemberApprovalContinuation(
      createGroupMemberApprovalDeps({
        agentRuntimeService: this.agentRuntimeService,
        messageModel: this.messageModel,
        threadModel: this.threadModel,
      }),
      inputParams,
    );
    if (memberContinuation) {
      log(
        'execAgent: approval targets group member %s, continuing it under supervisor op %s',
        memberContinuation.agentId,
        memberContinuation.parentOperationId,
      );
      const continuation = await this.execAgent(memberContinuation);
      await rearmGroupMemberDeadline(
        { agentRuntimeService: this.agentRuntimeService },
        memberContinuation,
        continuation,
      );
      return {
        ...continuation,
        groupMemberContinuation: true,
        supervisorOperationId: memberContinuation.parentOperationId,
      };
    }

    // The turn's fact reader lives for this one call: the topic-start stage
    // and the turn stages share its topic and settings reads.
    const runFacts = createRunFacts({
      db: this.db,
      seededUserSettings: this.userSettingsSeed,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

    const requestedTopic = inputParams.appContext?.topicId;
    if (
      requestedTopic &&
      // Without the Go engine this read tells a send nothing it does not read below.
      readGoAgentRuntimeDeployment() &&
      !inputParams.isolatedVisitorUserId &&
      (inputParams.commandId ||
        inputParams.appContext?.newThread ||
        inputParams.turnSource ||
        inputParams.legacySteerDelivery ||
        inputParams.reservedOperationId ||
        inputParams.replacesOperationId ||
        inputParams.interactiveStart)
    ) {
      const topic = await runFacts.topic(requestedTopic, () =>
        this.topicModel.findById(requestedTopic),
      );
      // Go owns admission, thread creation and interruption. A retry must
      // reach its receipt before any legacy reservation or supersession.
      if (topic && (startsReservedOnGo(inputParams) || (await concernsGo(this.db, topic)))) {
        const { signal } = inputParams;
        const run = await resolveRunEngine(this.execAgentTurnDeps, inputParams, {
          runFacts,
          throwIfExecutionAborted: async (stage) =>
            throwIfAborted(signal, `Agent execution aborted during ${stage}`),
        });
        if (run.engine === 'go-v1')
          return this.execAgentWithApprovalRollback(inputParams, runFacts, run);
      }
      runFacts.invalidateTopic(requestedTopic);
    }

    // Creating the thread here (rather than inside the turn) means a run that
    // asked for one is already a thread run by the time the reservation check
    // below reads `appContext.threadId` — same isolation as a follow-up inside
    // an existing thread.
    const { createdThreadId, params } = await resolveNewThread(
      { threadModel: this.threadModel },
      inputParams,
    );
    // The client needs the id back to pivot its optimistic `_new` thread bucket
    // and refresh the sidebar; every return path below must carry it.
    const withCreatedThread = (result: ExecAgentResult): ExecAgentResult =>
      createdThreadId ? { ...result, createdThreadId } : result;

    return withCreatedThread(
      await runWithTopicStart({ ...this.topicStartDeps, runFacts }, params, (p) =>
        this.execAgentWithApprovalRollback(p, runFacts),
      ),
    );
  }

  /**
   * A human decision is claimed before the rest of operation preparation reads
   * message history. Keep its rollback guard outside the large preparation
   * routine so every throw and every early return before createOperation starts
   * restores the exact pending rows, not only queue-start failures.
   */
  private async execAgentWithApprovalRollback(
    params: InternalExecAgentParams,
    runFacts?: RunFacts,
    engine?: RunEngine,
  ): Promise<ExecAgentResult> {
    const approvalClaim: ApprovalClaimState = {
      continuationPrepared: false,
      continuationStarted: false,
      rollbackSnapshot: [],
    };

    const runSlot: RunSlotClaim = {};
    const runFee: RunFeeClaim = {};

    try {
      return await execAgentTurn(
        this.execAgentTurnDeps,
        params,
        approvalClaim,
        runSlot,
        runFee,
        runFacts,
        engine,
      );
    } finally {
      await releaseUnstartedRunSlot(runSlot);
      await releaseUnstartedRunFee(runFee);
      if (
        !approvalClaim.continuationPrepared &&
        !approvalClaim.continuationStarted &&
        approvalClaim.rollbackSnapshot.length > 0
      ) {
        await this.messageModel.restoreHumanApproval(approvalClaim.rollbackSnapshot);
        log(
          'execAgent: restored %d approval rows before continuation startup',
          approvalClaim.rollbackSnapshot.length,
        );
      }
    }
  }

  /**
   * Execute Group Agent (Supervisor) in a single call
   *
   * This method handles Group-specific logic (topic with groupId) and delegates
   * the core agent execution to execAgent.
   *
   * Flow:
   * 1. Create topic with groupId (if needed)
   * 2. Delegate to execAgent for the rest
   */
  async execGroupAgent(
    params: ExecGroupAgentParams &
      Pick<
        InternalExecAgentParams,
        'apiKeyId' | 'clientIds' | 'fileIds' | 'interactiveStart' | 'oauthClientId'
      >,
  ): Promise<ExecGroupAgentResult> {
    const {
      agentId,
      clientIds,
      fileIds,
      groupId,
      interactiveStart,
      message,
      topicId: inputTopicId,
      newTopic,
    } = params;

    log(
      'execGroupAgent: agentId=%s, groupId=%s, message=%s',
      agentId,
      groupId,
      message.slice(0, 50),
    );

    // 1. Create topic with groupId if needed
    let topicId = inputTopicId;
    let isCreateNewTopic = false;

    // Create new topic when:
    // - newTopic is explicitly provided, OR
    // - no topicId is provided (default behavior for group chat)
    if (newTopic || !inputTopicId) {
      topicId = await createGroupAgentTopic(
        {
          ...this.precreatedTopicDeps(),
          topicRepo: new TopicRepository(this.db, this.userId, this.workspaceId),
        },
        { agentId, groupId, message, newTopic },
      );
      isCreateNewTopic = true;
      log('execGroupAgent: created new topic %s with groupId %s', topicId, groupId);
    }

    // 2. Delegate to execAgent with groupId in appContext.
    // execGroupAgent always runs the group's supervisor, so stamp the
    // orchestration role onto the run — it lands on the assistant message
    // metadata and drives supervisor-flavored UI rendering.
    const result = await this.execAgent({
      agentId,
      apiKeyId: params.apiKeyId,
      appContext: { groupId, orchestrationRole: 'supervisor', topicId },
      oauthClientId: params.oauthClientId,
      autoStart: true,
      clientIds,
      fileIds,
      interactiveStart,
      prompt: message,
      trigger: RequestTrigger.Chat,
    });

    log(
      'execGroupAgent: delegated to execAgent, operationId=%s, success=%s',
      result.operationId,
      result.success,
    );

    return {
      assistantMessageId: result.assistantMessageId,
      error: result.error,
      isCreateNewTopic,
      operationId: result.operationId,
      success: result.success,
      topicId: result.topicId,
      userMessageId: result.userMessageId,
    };
  }

  /**
   * Snapshot the agent that launched an agent → agent run (`metadata.agentSender`)
   * from the caller's own operation row; `resolveAgentSenderFromOperation` owns the
   * trust and shareability rules.
   */
  resolveSourceAgentSnapshot = (
    destinationAgentId: string,
    sourceOperationId?: string,
  ): Promise<AgentSenderMetadata | undefined> =>
    resolveAgentSenderFromOperation(sourceOperationId, {
      destinationAgentId,
      findAgentDisplayFields: (agentId) => this.agentModel.getAgentDisplayFields(agentId),
      findAgentVisibility: (agentId) => this.agentModel.getAgentVisibility(agentId),
      findChatGroupVisibility: async (chatGroupId) =>
        (await new ChatGroupModel(this.db, this.userId, this.workspaceId).findById(chatGroupId))
          ?.visibility ?? null,
      findOperation: (operationId) => this.agentOperationModel.findById(operationId),
      findTopic: (topicId) => this.topicModel.findById(topicId),
      findTriggerHop: (params) => this.messageModel.findLatestUserTurnHop(params),
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

  /**
   * `AgentRuntimeDelegate.runDeferredInit` implementation — see
   * `runDeferredOperationInit` in `./pipeline/deferredInit`.
   *
   * Arrow field (not a method) so it stays bound when handed to
   * AgentRuntimeService.
   */
  runDeferredInit = async (params: {
    operationId: string;
    request: AgentRunInitRequest;
    state: AgentState;
  }) =>
    runDeferredOperationInit(
      {
        agentDocumentsService: this.agentDocumentsService,
        agentModel: this.agentModel,
        bindTopicWorkingDirectory: (p) =>
          bindTopicWorkingDirectory({ topicModel: this.topicModel }, p),
        composioService: this.composioService,
        connectorModel: this.connectorModel,
        connectorToolModel: this.connectorToolModel,
        db: this.db,
        getMarketService: (runFacts) => this.getMarketService(runFacts),
        messageModel: this.messageModel,
        pluginModel: this.pluginModel,
        readFileContent: async (fileId, shareGate) =>
          (
            await new DocumentService(this.db, this.userId, this.workspaceId).parseFile(
              fileId,
              shareGate ? agentShareFileAccessScope(shareGate) : ordinaryFileAccessScope,
            )
          ).content ?? undefined,
        topicModel: this.topicModel,
        userId: this.userId,
        workspaceId: this.workspaceId,
      },
      params,
    );

  /**
   * `AgentRuntimeDelegate.verifyShareRunStillAuthorized` implementation — see
   * `isShareRunStillAuthorized` in `@/business/server/agent-share/runtime` — and why a per-step recheck (not only at step 0) is what actually stops a
   * revoked share's run: nothing tears down an operation that already exists,
   * and the visitor's own Stop button breaks the instant the share goes
   * private, so the step loop has to re-prove authorization itself.
   *
   * A plain top-level `db` read (not scoped to `this.userId`/workspace):
   * `agent_shares` has no ownership predicate applicable here — this call runs
   * from inside the CREATOR's own runtime step, so `this.db` is already the
   * correct connection.
   *
   * Arrow field (not a method) so it stays bound when handed to
   * AgentRuntimeService.
   */
  verifyShareRunStillAuthorized = async (params: {
    agentId: string;
    shareId: string;
    visitorUserId?: string;
  }): Promise<boolean> => isShareRunStillAuthorized(this.db, params);

  /**
   * `AgentRuntimeDelegate.startQueuedFollowUp` implementation — see
   * `startQueuedFollowUp` in `./steerQueue`.
   *
   * Arrow field (not a method) so it stays bound when handed to
   * AgentRuntimeService.
   */
  /**
   * `AgentRuntimeDelegate.injectQueuedFollowUp` implementation — see
   * `injectQueuedFollowUp` in `./steerQueue/inject`.
   *
   * Arrow field (not a method) so it stays bound when handed to
   * AgentRuntimeService.
   */
  injectQueuedFollowUp = async (params: {
    operationId: string;
    scope: SteerQueueScope;
    state: AgentState;
  }) =>
    injectQueuedFollowUp(
      { db: this.db, userId: this.userId, workspaceId: this.workspaceId },
      params,
    );

  startQueuedFollowUp = async (params: { operationId: string; scope: SteerQueueScope }) =>
    startQueuedFollowUp(
      { aiAgentService: this, db: this.db, userId: this.userId, workspaceId: this.workspaceId },
      params,
    );

  /**
   * Execute an agent in an isolated Thread context.
   *
   * Group/callAgent paths use this entry. It does not mark the child as a
   * virtual sub-agent and it does not install the async completion bridge.
   */
  // Arrow field (not a method) so it stays bound when handed to AgentRuntimeService.
  execSubAgent = async (
    params: ExecSubAgentParams,
    options: {
      /** The dispatching tab stands by on this channel to run the child's device-only LLM calls. */
      llmRelay?: SubAgentLlmRelayRequest;
    } = {},
  ): Promise<ExecSubAgentResult> => {
    const llmExecutor = await openSubAgentLlmRelay(options.llmRelay, {
      streamManager: createStreamEventManager(),
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

    return execAgentThreadRun(this.subAgentRunDeps, params, {
      isSubAgent: false,
      llmExecutor,
      logScope: 'execSubAgent',
    });
  };

  /** The tab stopped standing by on a sub-agent's relay channel: end it on the gateway. */
  releaseSubAgentLlmRelay = async (channel: string): Promise<{ success: boolean }> => ({
    success: await closeSubAgentLlmRelay(channel, this.userId, createStreamEventManager()),
  });

  /**
   * Execute a virtual sub-agent created by `lobe-agent.callSubAgent`.
   *
   * This path is a child operation of the current agent run. It is marked as a
   * sub-agent so it cannot recursively spawn more sub-agents, and it registers
   * the bridge that backfills the parent's placeholder tool message.
   */
  execVirtualSubAgent = async (
    params: ExecVirtualSubAgentParams,
    child?: TurnChild,
  ): Promise<ExecSubAgentResult> => {
    const result = await execAgentThreadRun(this.subAgentRunDeps, params, {
      background: params.background,
      chatConfig: params.chatConfig,
      child,
      deviceId: params.deviceId,
      isSubAgent: true,
      localDeviceId: params.localDeviceId,
      logScope: 'execVirtualSubAgent',
      // Sub-agent model is resolved at the spawn site (callSubAgent runner) from
      // the parent agent's `agencyConfig.subagent` and threaded through here as an
      // explicit override, so execAgent never re-reads the parent config.
      model: params.model,
      provider: params.provider,
      resumeParentOnComplete: true,
      stopAfterMs: subAgentStopMs(params.timeout),
      timeLimitMs: params.timeout,
    });
    await armSubAgentTimeout(this.subAgentRunDeps, params, result);
    return result;
  };

  /**
   * Stop a running `lobe-agent.callSubAgent` child for the agent that
   * dispatched it — see `cancelSubAgentThreadRun`. Runtime delegate entry.
   */
  cancelVirtualSubAgent = (
    params: CancelVirtualSubAgentParams,
  ): Promise<CancelVirtualSubAgentResult> =>
    cancelSubAgentThreadRun(
      {
        agentOperationModel: this.agentOperationModel,
        interruptTask: (p) => this.interruptTask(p),
        isOperationInterrupted: (operationId) => this.isOperationInterrupted(operationId),
        messageModel: this.messageModel,
        threadModel: this.threadModel,
      },
      params,
    );

  /**
   * Hand a topic's finished background sub-agent results to their parent agent
   * as a new turn — see `backgroundSubAgentDelivery`. Runtime delegate entry.
   */
  deliverBackgroundSubAgentResults = (params: {
    settledOperationId?: string;
    topicId: string;
  }): Promise<void> =>
    deliverBackgroundSubAgentResults(
      {
        agentOperationModel: this.agentOperationModel,
        appendResultMessages: this.appendBackgroundResultMessages,
        execAgent: (execParams) => this.execAgent(execParams),
        messageModel: this.messageModel,
        resolveInterventionConfig: () => resolveForegroundInterventionConfig(this.db, this.userId),
        topicModel: this.topicModel,
      },
      params,
    );

  /**
   * Land background sub-agent answers on the topic's main line as user
   * messages whose sender is each sub-agent. Serialized per topic
   * (with task callbacks too) so concurrent deliveries cannot anchor on the
   * same leaf and fork the line; ids derive from the call, so a retried
   * delivery skips what it already wrote. Returns the line's new leaf.
   */
  private appendBackgroundResultMessages = async (params: {
    agentId: string;
    results: BackgroundSubAgentResult[];
    topicId: string;
  }): Promise<string | undefined> => {
    const { agentId, results, topicId } = params;

    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${topicId}))`);
      const messageModel = new MessageModel(tx, this.userId, this.workspaceId);
      let leafId = await messageModel.getLastMainThreadSpineMessageId(topicId);

      for (const item of results) {
        const messageId = `subagent-cb-${item.callId}`;
        if (await messageModel.findById(messageId)) continue;

        await messageModel.create(
          {
            agentId,
            content: item.result,
            metadata: {
              subAgentCallback: {
                agentId: item.sender.agentId,
                name: item.sender.name,
                status: item.status,
                threadId: item.threadId,
              },
            },
            parentId: leafId,
            role: 'user',
            topicId,
          },
          messageId,
        );
        leafId = messageId;
      }

      return leafId;
    });
  };

  /**
   * Fork a single group member ("call agent member") under a `builtin-group-management`
   * tool call. Dispatches to the in-group (non-isolated, shared group session)
   * or isolated (own thread) path, installing the group-action member completion
   * bridge. Invoked once per member by the runtime's `agentMember` runner.
   *
   * Arrow field (not a method) so it stays bound when handed to the runtime
   * delegate.
   */
  execGroupMember = async (
    params: ExecGroupMemberParams,
    child?: TurnChild,
  ): Promise<ExecGroupMemberResult> => {
    if (params.mode === 'isolated') {
      return execIsolatedAgentMember(this.subAgentRunDeps, params, child);
    }

    return execAgentMember(this.subAgentRunDeps, params, child);
  };

  /**
   * Interrupts a running task and coordinates any device-hosted process shutdown.
   * Delegates to {@link InterventionController}.
   */
  async interruptTask(params: {
    operationId?: string;
    threadId?: string;
    topicId?: string;
  }): Promise<{
    deviceCancellationConfirmed?: boolean;
    operationId?: string;
    success: boolean;
    threadId?: string;
  }> {
    return this.interventionController.interruptTask(params);
  }

  /**
   * Flags whether the composer still holds user messages queued behind a run.
   * Delegates to {@link InterventionController}.
   */
  async setQueuedMessages(params: {
    followUpMode?: FollowUpBehavior;
    operationId: string;
    pending: boolean;
  }): Promise<{ success: boolean }> {
    return this.interventionController.setQueuedMessages(params);
  }

  /** Settle a parked approval batch and terminate its operation. */
  stopPendingApproval(params: {
    approvalResolutionRequestId?: string;
    batchId: string;
    operationId: string;
    toolMessageIds: string[];
    topicId: string;
  }): Promise<{ operationId: string; settledToolMessageIds: string[]; success: boolean }> {
    return this.interventionController.stopPendingApproval(params);
  }

  /** Retire the operation segment parked on an approval. */
  retirePendingApprovalOperation(operationId: string): Promise<void> {
    return this.interventionController.retirePendingApprovalOperation(operationId);
  }

  /** Owner-scoped runtime state used by the v2 router's crash-safe retry probe. */
  loadInterventionContinuationState(operationId: string): Promise<AgentState | null> {
    return this.interventionController.loadInterventionContinuationState(operationId);
  }

  /** Requeue an idle deterministic continuation without rebuilding its assistant turn. */
  ensureInterventionContinuationStarted(
    operationId: string,
  ): Promise<'already_started' | 'missing' | 'scheduled'> {
    return this.interventionController.ensureInterventionContinuationStarted(operationId);
  }

  /**
   * Repair the topic reconnect marker and release the exact start reservation
   * after a durable queue ACK. Delegates to {@link InterventionController}.
   */
  repairInterventionContinuationTopicAnchor(params: {
    assistantMessageId: string;
    continuationOperationId: string;
    resolutionRequestId: string;
    scope?: string | null;
    sourceOperationId: string;
    sourceToolMessageIds: string[];
    threadId?: string | null;
    topicId: string;
  }): Promise<void> {
    return this.interventionController.repairInterventionContinuationTopicAnchor(params);
  }
}
