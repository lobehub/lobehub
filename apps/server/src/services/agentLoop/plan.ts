import { create } from '@bufbuild/protobuf';
import { isTodoMutationCall } from '@lobechat/agent-runtime';
import { SkillsIdentifier } from '@lobechat/builtin-tool-skills';
import { mayRequireMandatoryApproval } from '@lobechat/const/plugin';
import { ToolNameResolver } from '@lobechat/context-engine';
import { hasHistoricalSkillCalls } from '@lobechat/mecha';
import { isDeviceOnlyMcpEndpoint } from '@lobechat/utils/mcpEndpoint';
import { TRPCError } from '@trpc/server';
import { eq, sql } from 'drizzle-orm';

import { AiModelModel } from '@/database/models/aiModel';
import { agents } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { idGenerator } from '@/database/utils/idGenerator';
import {
  type BranchHead,
  branchHead,
  initialBranch,
  writeBranch,
} from '@/database/utils/loopBranch';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type GatewayRoute,
  type Material,
  type Plan,
  PlanSchema,
  RouteSchema,
  ToolDefinitionSchema,
} from '@/server/modules/AgentLoop/proto/plan_pb';
import { resolveToolTimeoutMs } from '@/server/modules/AgentRuntime/resolveToolTimeout';
import { resolveServerModel } from '@/server/modules/ModelRuntime';

import { shouldUseAgentS3Tracing } from '../agentRuntime/snapshotStore';
import type { ExecAgentTurnDeps } from '../aiAgent/pipeline/execTurn';
import { collectSelectedSkillIds } from '../aiAgent/pipeline/operationSkillSet';
import { resolveRunSettings } from '../aiAgent/pipeline/runSettings';
import { discoverTools, type ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import type { TurnSetupDeps, TurnSetupResult } from '../aiAgent/pipeline/turnSetup';
import { applyShareGateToToolSet } from '../aiAgent/shareGate';
import type { InternalExecAgentParams } from '../aiAgent/types';
import type { Acceptance } from './accept';
import { agentDirectory, delegationSelection } from './agentDirectory';
import { historicalSkills } from './builtinContext';
import { includeCodeMode } from './code/definition';
import { bindDeviceDirectory, directoryFeature } from './deviceDirectory';
import { loopDeviceDiscovery, type projectDeviceLookup } from './deviceDiscovery';
import { deviceSkill, isSkillScript, skillDeviceFeature } from './deviceSkill';
import { afterCommit, boundEpoch, records } from './execution';
import type { prepareExternal } from './external/plan';
import { frozenContext, instructionVersion } from './frozenContext';
import type { Receiver } from './historyMessages';
import { dropHistory, type HistorySnapshot, writeHistory } from './historySnapshot';
import { interventionFor } from './intervention';
import { defaultMaxRuns, defaultTimeLimitMs } from './launchSource';
import { buildMaterials, scopedDocuments, selectedContext } from './materials';
import { buildPrompt } from './modelContext';
import { channelStamp, routeFacts, type RouteScope } from './modelRoute';
import { toolAnchorFeature } from './modelToolChanges';
import { type Launch, readLaunch } from './planProjection';
import { baseFeatures, compactionFeature } from './protocol';
import { shareVisitorContext } from './shareTools';
import {
  bindToolGrants,
  canonical,
  type HostSources,
  hostSources,
  policyVersion,
  recordPlanChange,
  sourceClock,
  version,
} from './sources';
import { encode, type LockedTurn, revoked, scopeKey, sha256 } from './state';
import {
  type Activation,
  historicalToolIds,
  isCatalogTool,
  selectActivatedTools,
  selectedHistory,
  withDiscoverableTools,
} from './toolActivation';
import { activatedContext } from './toolAnchors';
import { promptDevice, toolVariables } from './toolVariables';
import { bindWorkspaceDevice, isDeviceFileWrite, workspaceDeviceFeature } from './workspaceDevice';

export { version } from './sources';
type ProjectLookup = {
  afterAdmission?: (work: () => void) => void;
  projectDevice?: ReturnType<typeof projectDeviceLookup>;
};
export type PlanDeps = ProjectLookup & { senderTopic?: boolean } & Pick<
    ExecAgentTurnDeps,
    | 'agentDocumentsService'
    | 'composioService'
    | 'connectorModel'
    | 'connectorToolModel'
    | 'db'
    | 'getMarketService'
    | 'messageModel'
    | 'pluginModel'
    | 'userId'
    | 'workspaceId'
  >;
export type PlanTurn = Pick<
  TurnSetupResult,
  | 'assistantMessageId'
  | 'canUseDevice'
  | 'deviceAccessReason'
  | 'effectiveRequestedDeviceId'
  | 'isFixedDeviceTarget'
  | 'model'
  | 'priorHeadId'
  | 'priorMessages'
  | 'projectId'
  | 'provider'
  | 'topicBoundDeviceId'
  | 'topicId'
  | 'userMessageId'
> & {
  /** The stored history of a turn that is being projected again. */
  history?: Omit<HistorySnapshot, 'messages'>;
  /** Keep the context the turn already injected: only its tools are new. */
  keepContext?: boolean;
  /** The turn that is being projected again. A new one has no records yet. */
  receiver?: Receiver;
  requestTriggerMetadata: Pick<TurnSetupResult['requestTriggerMetadata'], 'trigger'>;
};
export type PlanInput = Pick<
  Acceptance,
  | 'agentSlug'
  | 'agentConfig'
  | 'resolvedAgentId'
  | 'runFacts'
  | 'disabledPluginIds'
  | 'autoSkillIds'
  | 'operationTaskId'
  | 'throwIfExecutionAborted'
> & { inheritedSkillIds?: string[]; historicalSkillCalls?: boolean };

type Ownership = { userId: string; workspaceId?: string | null };

export async function resolveRoute(
  db: LobeChatDatabase,
  owner: RouteScope,
  provider: string,
  model: string,
) {
  const facts = await routeFacts(db, owner, provider, model);
  const routeRef = sha256(JSON.stringify([scopeKey(owner), provider, model, facts]));
  return create(RouteSchema, {
    authorizationRef: facts.authorizationRef,
    capabilities: facts.capabilities,
    contextWindow: BigInt(facts.window),
    windowEstimated: facts.windowEstimated,
    model,
    optionsJson: facts.options,
    protocol: facts.protocol,
    provider,
    reservedOutput: BigInt(facts.reserved),
    routeRef,
  });
}

export function projectTools(
  discovery: ToolDiscoveryResult,
  deployment: LoopDeployment,
  deviceId?: string,
  canUseDevice = true,
  workspaceId?: string,
) {
  const resolver = new ToolNameResolver();
  const functions = (discovery.tools ?? []).flatMap((tool) =>
    typeof tool?.function?.name === 'string'
      ? [tool.function as { name: string; description?: string; parameters?: unknown }]
      : [],
  );
  const names = functions.map((fn) => fn.name);
  const claimed = new Set<string>();
  return functions.flatMap((fn) => {
    if (claimed.has(fn.name)) return [];
    const [binding] = resolver.resolve(
      [{ id: 'resolve', type: 'function', function: { name: fn.name, arguments: '{}' } }],
      discovery.toolManifestMap,
      names,
    );
    if (!binding) return [];
    const { identifier, apiName } = binding;
    const manifest = discovery.toolManifestMap[identifier];
    const api = manifest?.api?.find((item: { name: string }) => item.name === apiName);
    const installation = manifest?.type === 'mcp' ? manifest.connector?.id : undefined;
    const mapped = discovery.toolSourceMap[identifier];
    if (installation && mapped && mapped !== 'mcp') return [];
    const source = mapped ?? (manifest?.type === 'mcp' ? 'mcp' : undefined);
    const policy = installation
      ? discovery.connectorToolPolicies?.get(installation)?.get(apiName)
      : undefined;
    if (installation && !policy) return [];
    const endpoint = source === 'mcp' ? manifest?.mcpParams : undefined;
    const onDevice = !!endpoint && isDeviceOnlyMcpEndpoint(endpoint);
    const bound = onDevice ? endpoint.boundDevice : undefined;
    const selected = bound?.deviceId ?? deviceId;
    if (
      onDevice &&
      (!canUseDevice || (bound && (bound.workspaceId ?? null) !== (workspaceId ?? null)))
    )
      return [];
    const skill = !!selected && isSkillScript(identifier, apiName) && !onDevice;
    if (skill && (!canUseDevice || binding.type !== 'builtin' || (source && source !== 'builtin')))
      return [];
    const device =
      skill ||
      onDevice ||
      identifier === 'lobe-local-system' ||
      identifier === 'lobe-remote-device';
    if (
      device &&
      (!selected || !deployment.LOOP_DEVICE_GATEWAY_URL || !deployment.LOOP_DEVICE_RECEIPT_TOKEN)
    )
      return [];
    const child =
      (identifier === 'lobe-agent' && ['callSubAgent', 'cancelSubAgent'].includes(apiName)) ||
      (identifier === 'lobe-agent-management' && apiName === 'callAgent');
    const executor = child
      ? 'child'
      : device
        ? 'device'
        : discovery.toolExecutorMap[identifier] === 'client' || source === 'client'
          ? 'browser'
          : source === 'mcp'
            ? 'mcp'
            : source === 'composio' || source === 'lobehubSkill'
              ? 'plugin'
              : 'adapter';
    // The read grant and the approval decision are independent.
    const readOnly = policy
      ? policy.readOnly
      : api?.annotations?.readOnlyHint === true || api?.readOnly === true;
    const ownRule = api?.humanIntervention ?? manifest?.humanIntervention;
    const intervention =
      policy?.intervention === 'required' && mayRequireMandatoryApproval(ownRule)
        ? 'always'
        : (policy?.intervention ?? ownRule);
    // Scheduling hint only. SaveProgress checks the frozen rule against the actual call.
    const approvalRequired = !!intervention && intervention !== 'never';
    const target = device ? selected! : identifier;
    const schemaJson = JSON.stringify(fn.parameters ?? { type: 'object', properties: {} });
    claimed.add(fn.name);
    const definition = {
      apiName,
      approvalRequired,
      interventionJson: JSON.stringify(intervention ?? null),
      sourceType: binding.type,
      description: fn.description ?? '',
      executor,
      name: fn.name,
      namespace: identifier,
      ...(Number.isSafeInteger(api?.maxCallsPerOperation) &&
        api.maxCallsPerOperation > 0 &&
        api.maxCallsPerOperation <= 0xff_ff_ff_ff && {
          maxCallsPerOperation: api.maxCallsPerOperation,
        }),
      ...((api?.ordered === true || isTodoMutationCall(identifier, apiName)) && { ordered: true }),
      ...(typeof api?.serializeBy === 'string' &&
        api.serializeBy && {
          serializeBy: api.serializeBy,
        }),
      readOnly,
      schemaJson,
      scopes: [
        source ?? 'builtin',
        binding.type,
        ...(onDevice ? ['mcp.device.v1'] : skill ? [skillDeviceFeature] : []),
      ],
      target,
      timeoutMs:
        child || executor === 'mcp' || executor === 'plugin'
          ? 1_800_000n
          : BigInt(resolveToolTimeoutMs({ apiName, manifest })),
      // Pending MCP approvals are non-blocking on both transports. Once
      // claimed, the worker still waits for a real receipt or durable park.
      waitInTurn: child || (device && !onDevice) || executor === 'browser',
    };
    return [
      create(ToolDefinitionSchema, {
        ...definition,
        version: version(installation ? [installation, definition] : definition),
      }),
    ];
  });
}

export async function projectSources(...args: Parameters<typeof prepareProjection>) {
  return (await prepareProjection(...args)).finish(args[0]);
}

// Resolve remote services before admission. Only after the real topic exists
// may the host bind a working directory and re-read the delegation roster.
async function prepareProjection(
  inputDeps: PlanDeps,
  params: InternalExecAgentParams,
  input: PlanInput,
  turn: PlanTurn,
  deployment: LoopDeployment,
  gateway?: GatewayRoute,
  canUseSharedDevice = false,
  canBindDirectory = false,
  grants: Pick<
    HostSources,
    | 'executionPlan'
    | 'runSkillIds'
    | 'activatedToolIds'
    | 'canUseChildren'
    | 'canUseCode'
    | 'canUseDeviceMcp'
    | 'canUseDeviceSkill'
    | 'delegation'
    | 'shareGrants'
  > = {},
  activation?: Activation,
  previous?: Plan,
) {
  const deps = {
    ...inputDeps,
    agentDocumentsService: scopedDocuments(inputDeps, params, input, turn.topicId),
  };
  const { agentConfig, runFacts, resolvedAgentId, disabledPluginIds = [] } = input;
  const intervention = interventionFor(params);
  const settings = await resolveRunSettings({
    agentConfig,
    runFacts,
    shareGate: params.shareGate,
    workspaceId: deps.workspaceId,
  });
  if (params.disableTools || agentConfig.chatConfig?.toolMode === 'chat') {
    if (params.requireDevice)
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'Device tools are disabled for this run.',
      });
    grants.activatedToolIds = undefined;
    grants.executionPlan = undefined;
    grants.delegation = undefined;
    grants.runSkillIds = undefined;
    const { skills } = await buildMaterials(deps, params, input, turn);
    const selectedContent = selectedContext(params, skills);
    return {
      selectedContent,
      finish: async (committing: PlanDeps) => ({
        tools: [],
        deviceDirectory: undefined,
        ...(await buildPrompt({
          deps: committing,
          params,
          input,
          turn,
          settings,
          tools: [],
          skills,
        })),
      }),
    };
  }
  const policy = {
    canUseDevice: turn.canUseDevice,
    canUseSharedDevice,
    requestedId:
      turn.effectiveRequestedDeviceId ??
      turn.topicBoundDeviceId ??
      agentConfig.agencyConfig?.boundDeviceId ??
      undefined,
    target: agentConfig.agencyConfig?.executionTarget ?? undefined,
  };
  const deviceDiscovery =
    deps.projectDevice?.reuse(policy) ?? loopDeviceDiscovery(deps, deployment, gateway, policy);
  const result = await discoverTools(
    {
      ...deps,
      deviceDiscovery,
      getMarketService: () => deps.getMarketService(runFacts),
    },
    {
      agentConfig,
      appContext: {
        ...params.appContext,
        topicId: turn.topicId,
        projectId: params.shareGate ? undefined : turn.projectId,
      },
      assistantMessageId: turn.assistantMessageId,
      autoSkillIds: input.autoSkillIds ?? [],
      canUseDevice: turn.canUseDevice,
      deviceAccessReason: turn.deviceAccessReason,
      disabledPluginIds,
      model: turn.model,
      persistAgentId: resolvedAgentId,
      prompt: params.prompt,
      provider: turn.provider,
      resolvedAgentId,
      runFacts,
      shareGate: params.shareGate,
      topicId: turn.topicId,
      trigger: params.trigger,
      userMessageId: turn.userMessageId,
    },
    {
      additionalPluginIds: params.additionalPluginIds,
      botContext: params.botContext,
      discordContext: params.discordContext,
      agentSlug: input.agentSlug,
      attachedFileIds: params.fileIds,
      disabledPluginIds: [...disabledPluginIds, ...settings.uninstalledBuiltinIds],
      disableLocalSystem: params.disableLocalSystem,
      exclusivePluginIds: params.exclusivePluginIds,
      functionTools: params.functionTools,
      globalMemoryEnabled: settings.globalMemoryEnabled,
      hasMentionedAgents: !!grants.delegation?.mentions.length,
      isFixedDeviceTarget: turn.isFixedDeviceTarget,
      loadHistoryMessages: async () => turn.priorMessages ?? [],
      localDeviceId: params.localDeviceId,
      requestedDeviceId: turn.effectiveRequestedDeviceId,
      requestTrigger: turn.requestTriggerMetadata.trigger,
      requireDevice: params.requireDevice,
      selectedToolIds: params.selectedToolIds,
      throwIfExecutionAborted: input.throwIfExecutionAborted,
      topicBoundDeviceId: turn.topicBoundDeviceId,
    },
  );
  grants.executionPlan = result.executionPlan;
  if (params.shareGate) {
    const { skillGrants, toolGrants } = params.shareGate.shareConfig;
    grants.shareGrants = { skillGrants, toolGrants };
    applyShareGateToToolSet(
      {
        activatableToolIds: [],
        enabledToolIds: result.toolsResult.enabledToolIds,
        executorMap: result.toolExecutorMap,
        manifestMap: result.toolManifestMap,
        sourceMap: result.toolSourceMap,
        tools: result.tools,
      },
      params.shareGate,
    );
  }
  // The resolved skill pool narrows the two affected manifests before
  // projecting either callable functions or their prompt instructions.
  const { skills } = await buildMaterials(deps, params, input, turn, result);
  const runSkillIds = skills?.skills.map((skill) => skill.identifier);
  const workspace: Material[] = [];
  const pool = withDiscoverableTools(result, turn, !!params.exclusivePluginIds);
  const projected = projectTools(
    pool.discovery,
    deployment,
    result.activeDeviceId,
    turn.canUseDevice,
    deps.workspaceId,
  ).filter((tool) => {
    if (
      (intervention.approvalMode === 'headless' || intervention.unattended) &&
      tool.interventionJson === '"always"'
    )
      return false;
    if (tool.scopes[2] === 'mcp.device.v1') return deviceDiscovery.mcp.has(tool.target);
    if (tool.executor !== 'device') return true;
    if (deviceSkill(tool))
      return (
        !!grants.canUseDeviceSkill &&
        canBindDirectory &&
        (grants.executionPlan?.kind === 'device' ||
          grants.executionPlan?.kind === 'device-wakeable') &&
        grants.executionPlan.deviceId === tool.target &&
        deviceDiscovery.skills.has(tool.target) &&
        !deviceDiscovery.shared.has(tool.target)
      );
    if (tool.namespace === 'lobe-local-system' && !canBindDirectory) {
      if (params.requireDevice)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'This worker cannot apply device directory policies.',
        });
      return false;
    }
    const grant = deviceDiscovery.shared.get(tool.target);
    if (!bindWorkspaceDevice(tool, grant)) return false;
    if (grant) tool.version = version([tool.version, grant]);
    return true;
  });
  // The share gate above kept only what the creator granted.
  const eligible = projected.filter(
    (tool) =>
      (tool.executor !== 'child' || (grants.canUseChildren && !params.shareGate)) &&
      (tool.scopes[2] !== 'mcp.device.v1' || grants.canUseDeviceMcp) &&
      (!isDeviceFileWrite(tool) || deviceDiscovery.fileVersions.has(tool.target)),
  );
  // A visitor answers while the turn runs. No later turn could take the answer.
  if (params.shareGate) for (const tool of eligible) tool.waitInTurn = true;
  const selectedContent = selectedContext(params, skills, result, eligible);
  const selected = await selectActivatedTools(eligible, pool, grants, workspace, activation);
  const tools = includeCodeMode(
    selected,
    !params.shareGate && !!grants.canUseCode && agentConfig.chatConfig?.enableCodeMode === true,
  );
  // Asks the device, so it stays out of the transaction that stores the plan.
  const device = params.exclusivePluginIds
    ? undefined
    : await promptDevice(runFacts, pool.discovery, frozenContext(previous)?.device);
  const finish = async (committing: PlanDeps) => {
    const deviceDirectory = await bindDeviceDirectory(
      committing,
      agentConfig.agencyConfig,
      turn,
      tools,
      workspace,
      result.executionPlan?.target === 'local',
      deviceDiscovery.directories,
      params.shareGate?.visitorUserId,
    );
    for (const tool of tools) {
      if (
        tool.executor === 'adapter' &&
        !isCatalogTool(tool) &&
        (turn.projectId || input.operationTaskId || grants.executionPlan)
      ) {
        tool.version = version([
          String(tool.version),
          turn.projectId,
          input.operationTaskId,
          grants.executionPlan,
        ]);
      }
    }
    const enabled = tools.filter((tool) => !isDeviceFileWrite(tool) || !!deviceDirectory?.path);
    // Keep execution and prompting on the same filtered pool. Turns
    // without a callable skills adapter need no duplicate catalogue.
    grants.runSkillIds =
      !params.shareGate &&
      enabled.some((t) => t.executor === 'adapter' && t.namespace === SkillsIdentifier)
        ? runSkillIds
        : undefined;
    if (activation && previous) {
      return {
        tools: enabled,
        materials: previous.materials,
        contextJson: await activatedContext(previous, enabled, pool.discovery, activation, (text) =>
          toolVariables(
            {
              deps: committing,
              device,
              discovery: pool.discovery,
              input,
              agentShareVisitor: params.shareGate && shareVisitorContext(params.shareGate),
              // Activation is off for an explicit tool list.
              restricted: false,
              settings,
              tools: enabled,
              turn,
              workingDirectory: deviceDirectory?.path,
            },
            text,
          ),
        ),
        history: undefined,
        deviceDirectory,
        documentReads: undefined,
      };
    }
    const directory = await agentDirectory(
      committing,
      resolvedAgentId,
      agentConfig.visibility !== 'private',
      grants.delegation,
      enabled,
    );
    const prompt = await buildPrompt({
      deps: committing,
      device,
      params,
      input,
      turn,
      settings,
      tools: enabled,
      eligible,
      discovery: pool.discovery,
      skills,
      workspace,
      workingDirectory: deviceDirectory?.path,
      mentionedAgents: directory && JSON.parse(directory.text).mentionedAgents,
    });
    return { tools: enabled, ...prompt, deviceDirectory };
  };
  return { finish, selectedContent };
}

export async function reserveBranch(
  db: LobeChatDatabase,
  owner: Ownership,
  topicId: string,
  turnId: string,
  threadId?: string | null,
  expectedHistoryRev?: number,
  // Saves the reservation together with other changes to the locked row.
  save = (next: BranchHead, current: BranchHead | null) =>
    writeBranch(db, owner, topicId, threadId, current, next),
) {
  const current = await branchHead(db, owner, topicId, threadId, true);
  const row = current ?? initialBranch();
  if (current === undefined || row.activeTurnId)
    throw new TRPCError({ code: 'CONFLICT', message: 'Another turn owns this conversation.' });
  if (expectedHistoryRev !== undefined && row.historyRev !== expectedHistoryRev)
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'Conversation history changed. Refresh the conversation before sending.',
    });
  const next = {
    ...row,
    activeTurnId: turnId,
    generation: row.generation + 1,
    historyRev: row.historyRev + 1,
  };
  if (!(await save(next, current)))
    throw new TRPCError({ code: 'CONFLICT', message: 'Branch changed.' });
  return next;
}

async function readPlanInputs(
  deps: PlanDeps,
  params: InternalExecAgentParams,
  input: PlanInput,
  turn: PlanTurn,
  supported?: readonly string[],
  external?: Awaited<ReturnType<typeof prepareExternal>>,
) {
  const [stored] = await deps.db
    .select({
      channel: external ? sql<string>`''` : channelStamp(deps, turn.provider, turn.model),
      clock: sourceClock(
        deps.userId,
        input.resolvedAgentId,
        deps.workspaceId,
        params.shareGate?.shareId,
        params.appContext?.groupId,
        turn.topicId,
      ),
    })
    .from(agents)
    .where(eq(agents.id, input.resolvedAgentId));
  if (!stored) revoked();
  turn = selectedHistory(turn);
  const sources = hostSources.parse({
    activatedToolIds:
      external ||
      params.exclusivePluginIds ||
      params.disableTools ||
      input.agentConfig.chatConfig?.toolMode === 'chat'
        ? undefined
        : await historicalToolIds(deps, turn, params.appContext?.threadId),
    additionalPluginIds: params.additionalPluginIds,
    delegation:
      external || !supported?.includes('child.v1') ? undefined : delegationSelection(params),
    canUseChildren: supported?.includes('child.v1') ?? false,
    canUseDeviceSkill: supported?.includes(skillDeviceFeature) ?? false,
    canUseDeviceMcp: supported?.includes('mcp.device.v1') ?? false,
    canBindDirectory: supported?.includes(directoryFeature) ?? false,
    canUseSharedDevice: supported?.includes(workspaceDeviceFeature) ?? false,
    canUseCode: supported?.includes('code.v1') ?? false,
    canUseDevice: turn.canUseDevice,
    deviceAccessReason: turn.deviceAccessReason,
    deviceId: turn.effectiveRequestedDeviceId ?? turn.topicBoundDeviceId ?? undefined,
    disableLocalSystem: params.disableLocalSystem,
    disableTools: !!params.disableTools,
    followUpSettings: {
      acceptsArtboardWorks: params.acceptsArtboardWorks,
      acceptsFileWorks: params.acceptsFileWorks,
      acceptsImageToolErrorCard: params.acceptsImageToolErrorCard,
      clientProtocol: params.clientProtocol,
      llmExecutor: params.llmExecutor,
    },
    exclusivePluginIds: params.exclusivePluginIds,
    fileIds: params.fileIds,
    historicalSkillCalls: hasHistoricalSkillCalls(turn.priorMessages ?? []),
    inheritedSkillIds: collectSelectedSkillIds(turn.priorMessages ?? []),
    isFixedDeviceTarget: turn.isFixedDeviceTarget,
    localDeviceId: params.localDeviceId,
    requireDevice: params.requireDevice,
    projectedModel: external ? undefined : [turn.provider, turn.model],
    revision: '',
    selectedSkillIds: params.selectedSkillIds,
    selectedToolIds: params.selectedToolIds,
    snapshot: sha256(stored.clock),
    projectId: params.shareGate ? undefined : turn.projectId,
    taskId: params.shareGate ? undefined : input.operationTaskId,
    activatedSkills: params.shareGate
      ? undefined
      : historicalSkills(turn, deps.userId, !!deps.workspaceId),
    version: 1,
  });
  // Only the selected spine influences the plan. Ignore incidental
  // presentation state (setupTurn can persist a new activeBranchIndex).
  const binding = sha256(
    canonical([
      sources,
      stored.channel,
      turn.topicId,
      turn.userMessageId,
      turn.assistantMessageId,
      turn.priorHeadId,
      turn.priorMessages?.map((row) => [row.id, row.parentId, row.updatedAt]) ?? [],
      turn.requestTriggerMetadata.trigger,
      turn.topicBoundDeviceId,
      turn.effectiveRequestedDeviceId,
    ]),
  );
  return { binding, sources, turn, clock: stored.clock };
}

async function planRoute(deps: PlanDeps, params: InternalExecAgentParams, turn: PlanTurn) {
  return resolveRoute(
    deps.db,
    { userId: deps.userId, workspaceId: deps.workspaceId, shareVisitor: !!params.shareGate },
    turn.provider,
    turn.model,
  );
}

export async function prepareNativePlan(
  deps: PlanDeps,
  params: InternalExecAgentParams,
  input: Acceptance,
  preview: PlanTurn,
  deployment: LoopDeployment,
  supported: readonly string[],
  gateway?: GatewayRoute,
) {
  const { binding, sources, turn } = await readPlanInputs(deps, params, input, preview, supported);
  const { finish, selectedContent } = await prepareProjection(
    deps,
    params,
    input,
    turn,
    deployment,
    gateway,
    sources.canUseSharedDevice,
    sources.canBindDirectory,
    sources,
  );
  const route = await planRoute(deps, params, turn);
  return {
    binding,
    finish,
    route,
    sources,
    selectedContent,
    userMessageId: turn.userMessageId,
    assistantMessageId: turn.assistantMessageId,
  };
}

type Prepared = Awaited<ReturnType<typeof prepareNativePlan>>;

/** Reuse the preview discovery. For thread and shared sends the target is
 * known only inside setupTurn, immediately before inserting the user row. */
export function prepareSelection(
  preview: Prepared | undefined,
  deps: PlanDeps,
  params: InternalExecAgentParams,
  input: Acceptance,
  deployment: LoopDeployment,
  supported: readonly string[],
  gateway?: GatewayRoute,
) {
  let plan = preview;
  const prepareUserContent: TurnSetupDeps['prepareUserContent'] = async (turn) => {
    const userMessageId =
      plan?.userMessageId ?? params.clientIds?.userMessageId ?? idGenerator('messages', 18);
    const assistantMessageId =
      plan?.assistantMessageId ??
      params.clientIds?.assistantMessageId ??
      idGenerator('messages', 18);
    plan ??= await prepareNativePlan(
      deps,
      params,
      input,
      {
        ...turn,
        userMessageId,
        assistantMessageId,
      },
      deployment,
      supported,
      gateway,
    );
    return { assistantMessageId, userMessageId, content: plan.selectedContent ?? params.prompt };
  };
  return {
    get plan() {
      return plan;
    },
    prepareUserContent:
      params.selectedSkillIds?.length || params.selectedToolIds?.length
        ? prepareUserContent
        : undefined,
  };
}

export async function buildPlan(
  deps: PlanDeps,
  params: InternalExecAgentParams,
  input: PlanInput,
  turn: PlanTurn,
  deployment: LoopDeployment,
  generation: number,
  causeId: string,
  supported?: readonly string[],
  external?: Awaited<ReturnType<typeof prepareExternal>>,
  gateway?: GatewayRoute,
  prepared?: Awaited<ReturnType<typeof prepareNativePlan>>,
) {
  const checked = await readPlanInputs(deps, params, input, turn, supported, external);
  if (prepared && (external || prepared.binding !== checked.binding))
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'Plan inputs changed during admission. Retry the command.',
    });
  const sources = prepared?.sources ?? checked.sources;
  const { tools, materials, deviceDirectory, documentReads, contextJson, history } = external
    ? {
        tools: [external.tool],
        materials: [],
        deviceDirectory: undefined,
        documentReads: undefined,
        contextJson: undefined,
        history: undefined,
      }
    : prepared
      ? await prepared.finish(deps)
      : await projectSources(
          deps,
          params,
          input,
          checked.turn,
          deployment,
          gateway,
          sources.canUseSharedDevice,
          sources.canBindDirectory,
          sources,
        );
  sources.deviceDirectory = deviceDirectory;
  sources.documentReads = documentReads;
  if (!external) bindToolGrants(tools, checked.clock);
  const route = prepared?.route ?? external?.route ?? (await planRoute(deps, params, turn));
  const tracePolicy = shouldUseAgentS3Tracing() ? 'full' : 'off';
  const features = [
    ...baseFeatures,
    ...(!external && supported?.includes(compactionFeature) ? [compactionFeature] : []),
    ...(external ? ['hetero.v1'] : []),
    ...(params.shareGate ? ['visitor.v1'] : []),
    ...(tools.length ? ['actions.v1', 'tools.v1'] : []),
    ...(!external && tools.length && supported?.includes(toolAnchorFeature)
      ? [toolAnchorFeature]
      : []),
    ...(tools.some((tool) => tool.executor === 'device') ? ['device.v1'] : []),
    ...(tools.some((tool) => !!tool.deviceOwnerId) ? [workspaceDeviceFeature] : []),
    ...(deviceDirectory ? [directoryFeature] : []),
    ...(tools.some(deviceSkill) ? [skillDeviceFeature] : []),
    ...(tools.some((tool) => tool.scopes[2] === 'mcp.device.v1') ? ['mcp.device.v1'] : []),
    ...(tools.some((tool) => tool.executor === 'child') ? ['child.v1'] : []),
    ...(tools.some((tool) => tool.executor === 'code') ? ['code.v1'] : []),
    ...(tracePolicy === 'full' ? ['trace.v1'] : []),
  ];
  const plan = create(PlanSchema, {
    budget: {
      maxRuns: external ? 1 : (params.maxSteps ?? defaultMaxRuns),
      maxParallel: external ? 1 : 4,
      maxDepth: 8,
      deadlineMs: BigInt(
        Date.now() + (external?.timeoutMs ?? params.timeLimitMs ?? defaultTimeLimitMs),
      ),
      // Only a child answers a parent. A verification round just belongs to one.
      parentTurn: params.loopSource?.kind === 'child' ? params.parentOperationId : undefined,
    },
    causeId,
    contextJson,
    interventionJson: JSON.stringify(interventionFor(params)),
    delegatedCall: external?.call,
    features,
    generation: BigInt(generation),
    groupId: params.appContext?.groupId ?? undefined,
    materials,
    route,
    threadId: params.appContext?.threadId ?? undefined,
    tools,
    tracePolicy,
    versions: {
      policy: policyVersion(sources.snapshot, sources.documentReads),
      tools: version(tools),
      instructions: instructionVersion(materials, contextJson),
      capabilities: version([features, route.capabilities]),
      authorization: version(route.authorizationRef),
      route: version(route.routeRef),
    },
  });
  return { history, plan, sources };
}

const signalFeature = 'agent_signal.v1';

// Signal policy execution stays on the host even when no archive is
// requested. Only workers advertising the source format receive the flag.
export function setSignalCapture(plan: Plan, supported: readonly string[], enabled: boolean) {
  const capture =
    enabled &&
    plan.tracePolicy === 'full' &&
    supported.includes(signalFeature) &&
    !plan.features.includes('visitor.v1');
  if (capture === plan.features.includes(signalFeature)) return;
  plan.features = plan.features.filter((f) => f !== signalFeature);
  if (capture) plan.features.push(signalFeature);
  if (plan.versions)
    plan.versions.capabilities = version([plan.features, plan.route?.capabilities]);
}

export async function storePlan(
  db: LobeChatDatabase,
  turnId: string,
  branchId: string,
  plan: Plan,
  hostContext?: string,
  sources?: HostSources,
  restoredHead?: Pick<LockedTurn, 'headVersion' | 'state'>,
  history?: HistorySnapshot,
) {
  if (sources && !sources.revision) await recordPlanChange(db, turnId, plan, sources, 1);
  const store = records(db, turnId);
  const existing = await store.get<Launch>('launch', 'plan');
  const previous = existing?.data.history;
  const stored = history ? await writeHistory(db, turnId, history, previous) : previous;
  const encoded = encode(PlanSchema, plan);
  const data = {
    branchId,
    causeId: plan.causeId,
    plan: encoded,
    digest: sha256(encoded),
    hostContext: hostContext ?? existing?.data.hostContext,
    history: stored,
    sources: sources ?? existing?.data.sources,
  };
  if (restoredHead) {
    await store.mutate([
      {
        collection: 'head',
        id: 'state',
        data: restoredHead.state,
        version: restoredHead.headVersion,
      },
      { collection: 'launch', id: 'plan', data, version: existing?.version },
    ]);
  } else await store.write('launch', 'plan', data, existing?.version);
  const epoch = boundEpoch(db, turnId);
  if (previous && previous.digest !== stored?.digest && epoch !== undefined)
    afterCommit(db, (outer) => dropHistory(outer, turnId, previous, epoch));
  return stored;
}

export async function prepareSwitch(turn: LockedTurn, plan: Plan, model: string, provider: string) {
  if (!plan.versions || !turn.state.branchId || !model || !provider) revoked();
  const { db, row } = turn;
  const available = await new AiModelModel(
    db,
    row.userId,
    row.workspaceId ?? undefined,
  ).findByIdAndProvider(model, provider);
  if (!available?.enabled) {
    await resolveServerModel(provider, model).catch(() => revoked());
  }
  const route = await resolveRoute(
    db,
    { userId: row.userId, workspaceId: row.workspaceId, shareVisitor: !!turn.state.agentShare },
    provider,
    model,
  );
  plan.route = route;
  plan.versions.route = version(route.routeRef);
  plan.versions.authorization = version(route.authorizationRef);
  plan.versions.capabilities = version([plan.features, route.capabilities]);
  // Do not publish an unaccepted route. The command stream retains the
  // latest accepted intent if the caller loses its response before saving.
  const branchId = turn.state.branchId;
  return async () => {
    const recipe = await readLaunch(db, row.id);
    await storePlan(
      db,
      row.id,
      branchId,
      plan,
      undefined,
      recipe?.sources ? hostSources.parse(recipe.sources) : undefined,
    );
  };
}

export async function switchRoute(turn: LockedTurn, plan: Plan, model: string, provider: string) {
  const publish = await prepareSwitch(turn, plan, model, provider);
  await publish();
}

export function unappliedSwitch(turn: LockedTurn, plan: Plan) {
  const requested = turn.runtime?.latestSwitch;
  if (
    !turn.state.stopRequested &&
    requested?.kind === 'switch' &&
    (requested.model !== plan.route?.model || requested.provider !== plan.route?.provider)
  )
    return requested;
}
