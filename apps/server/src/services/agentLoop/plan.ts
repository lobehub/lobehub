import { create } from '@bufbuild/protobuf';
import { ToolNameResolver } from '@lobechat/context-engine';
import { TRPCError } from '@trpc/server';
import { and, eq } from 'drizzle-orm';

import { AiModelModel } from '@/database/models/aiModel';
import { agentLoopBranches, agentLoopPlans, agents } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type Plan,
  PlanSchema,
  RouteSchema,
  ToolDefinitionSchema,
} from '@/server/modules/AgentLoop/proto/plan_pb';
import { resolveServerModel } from '@/server/modules/ModelRuntime';

import { shouldUseAgentS3Tracing } from '../agentRuntime/snapshotStore';
import type { ExecAgentTurnDeps } from '../aiAgent/pipeline/execTurn';
import { resolveRunSettings } from '../aiAgent/pipeline/runSettings';
import type { ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import { discoverTools } from '../aiAgent/pipeline/toolDiscovery';
import type { TurnSetupResult } from '../aiAgent/pipeline/turnSetup';
import { applyShareGateToToolSet } from '../aiAgent/shareGate';
import type { InternalExecAgentParams } from '../aiAgent/types';
import type { Acceptance } from './accept';
import { routeFacts } from './modelRoute';
import { encode, type LockedTurn, revoked, scopeKey, sha256 } from './state';

export const version = (value: unknown) =>
  BigInt('0x' + sha256(JSON.stringify(value) ?? '').slice(0, 12)) || 1n;
export const leaseMs = 15 * 60_000;
export const protocol = 'lobehub.loop.v1';
export const baseFeatures = ['turn.v1', 'sync.v1', 'park.v1', 'view.v1', 'switch.v1', 'context.v1'];

type Ownership = { userId: string; workspaceId?: string | null };

export async function resolveRoute(
  db: LobeChatDatabase,
  owner: Ownership,
  provider: string,
  model: string,
  optionsJson = '{}',
) {
  const facts = await routeFacts(db, owner, provider, model, optionsJson);
  const routeRef = sha256(JSON.stringify([scopeKey(owner), provider, model, facts]));
  return create(RouteSchema, {
    authorizationRef: sha256(JSON.stringify([owner.userId, routeRef])),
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
    const source = discovery.toolSourceMap[identifier];
    const device = identifier === 'lobe-local-system' || identifier === 'lobe-remote-device';
    if (
      device &&
      (!deviceId || !deployment.LOOP_DEVICE_GATEWAY_URL || !deployment.LOOP_DEVICE_RECEIPT_TOKEN)
    )
      return [];
    const executor = device
      ? 'device'
      : discovery.toolExecutorMap[identifier] === 'client' || source === 'client'
        ? 'browser'
        : identifier === 'lobe-agent' && ['callAgent', 'callSubAgent'].includes(apiName)
          ? 'child'
          : source === 'mcp'
            ? 'mcp'
            : source === 'composio' || source === 'lobehubSkill'
              ? 'plugin'
              : 'adapter';
    // No inferred write permission: a missing/dynamic policy requires review.
    const readOnly = api?.annotations?.readOnlyHint === true || api?.readOnly === true;
    const approvalRequired =
      api?.humanIntervention === 'always' ||
      api?.humanIntervention === 'required' ||
      typeof api?.humanIntervention === 'object' ||
      (!readOnly && api?.humanIntervention !== 'never');
    const target = device ? deviceId! : identifier;
    const schemaJson = JSON.stringify(fn.parameters ?? { type: 'object', properties: {} });
    claimed.add(fn.name);
    return [
      create(ToolDefinitionSchema, {
        apiName,
        approvalRequired,
        description: fn.description ?? '',
        executor,
        name: fn.name,
        namespace: identifier,
        readOnly,
        schemaJson,
        scopes: [source ?? 'builtin', binding.type],
        target,
        timeoutMs: 120000n,
        version: version([fn.name, schemaJson, target, executor, approvalRequired]),
        waitInTurn: device || executor === 'browser',
      }),
    ];
  });
}

async function discover(
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  input: Acceptance,
  turn: TurnSetupResult,
  deployment: LoopDeployment,
) {
  if (params.disableTools || input.agentConfig.chatConfig?.toolMode === 'chat') return [];

  const { agentConfig, runFacts, resolvedAgentId, disabledPluginIds = [] } = input;
  const settings = await resolveRunSettings({
    agentConfig,
    runFacts,
    shareGate: params.shareGate,
    workspaceId: deps.workspaceId,
  });
  const result = await discoverTools(
    {
      ...deps,
      getMarketService: () => deps.getMarketService(runFacts),
    },
    {
      agentConfig,
      appContext: { ...params.appContext, topicId: turn.topicId },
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
      hasMentionedAgents: !!params.mentionedAgents?.length,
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
  if (params.shareGate) {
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
  const projected = projectTools(
    result,
    deployment,
    turn.effectiveRequestedDeviceId ?? turn.topicBoundDeviceId ?? result.activeDeviceId,
  );
  // A visitor cannot exercise a creator's browser, credentials or private
  // execution environment. Only granted, automatic, read-only builtins run.
  return params.shareGate
    ? projected.filter(
        (tool) =>
          tool.executor === 'adapter' &&
          tool.readOnly &&
          !tool.approvalRequired &&
          tool.scopes[1] === 'builtin',
      )
    : projected;
}

export async function reserveBranch(
  db: LobeChatDatabase,
  owner: Ownership,
  topicId: string,
  turnId: string,
  threadId?: string | null,
  expectedHistoryRev?: number,
) {
  const scope = scopeKey(owner),
    branch = threadId ?? 'main';
  await db
    .insert(agentLoopBranches)
    .values({ scopeKey: scope, branch, topicId })
    .onConflictDoNothing();
  const [row] = await db
    .select()
    .from(agentLoopBranches)
    .where(
      and(
        eq(agentLoopBranches.topicId, topicId),
        eq(agentLoopBranches.scopeKey, scope),
        eq(agentLoopBranches.branch, branch),
      ),
    )
    .for('update');
  if (!row || row.activeTurnId)
    throw new TRPCError({ code: 'CONFLICT', message: 'Another turn owns this conversation.' });
  if (expectedHistoryRev !== undefined && row.historyRev !== expectedHistoryRev)
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'Conversation history changed. Refresh the conversation before sending.',
    });
  const [next] = await db
    .update(agentLoopBranches)
    .set({
      activeTurnId: turnId,
      generation: row.generation + 1,
      historyRev: row.historyRev + 1,
    })
    .where(eq(agentLoopBranches.id, row.id))
    .returning();
  return next;
}

export async function buildPlan(
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  input: Acceptance,
  turn: TurnSetupResult,
  deployment: LoopDeployment,
  generation: number,
  causeId: string,
) {
  const tools = await discover(deps, params, input, turn, deployment);
  const { agentConfig } = input;
  const { temperature, top_p, frequency_penalty, presence_penalty, max_tokens } =
    agentConfig.params ?? {};
  const route = await resolveRoute(
    deps.db,
    deps,
    turn.provider,
    turn.model,
    JSON.stringify({ temperature, top_p, frequency_penalty, presence_penalty, max_tokens }),
  );
  const tracePolicy = shouldUseAgentS3Tracing() ? 'full' : 'off';
  const features = [
    ...baseFeatures,
    ...(params.shareGate ? ['visitor.v1'] : []),
    ...(tools.length ? ['actions.v1', 'tools.v1'] : []),
    ...(tools.some((tool) => tool.executor === 'device') ? ['device.v1'] : []),
    ...(tracePolicy === 'full' ? ['trace.v1'] : []),
  ];
  const role = [agentConfig.systemRole, params.instructions].filter(Boolean).join('\n\n');
  const [stored] = await deps.db
    .select({ updatedAt: agents.updatedAt })
    .from(agents)
    .where(eq(agents.id, input.resolvedAgentId));
  if (!stored) revoked();
  return create(PlanSchema, {
    budget: {
      maxRuns: params.maxSteps ?? 500,
      maxParallel: 4,
      maxDepth: 8,
      deadlineMs: BigInt(Date.now() + (params.timeLimitMs ?? 24 * 60 * 60 * 1000)),
      parentTurn: params.parentOperationId,
    },
    causeId,
    features,
    generation: BigInt(generation),
    groupId: params.appContext?.groupId ?? undefined,
    materials: role
      ? [
          {
            id: 'system',
            kind: 'system',
            text: role,
            origin: 'agent',
            required: true,
            version: version(role),
          },
        ]
      : [],
    route,
    threadId: params.appContext?.threadId ?? undefined,
    tools,
    tracePolicy,
    versions: {
      policy: BigInt(stored.updatedAt.getTime()),
      tools: version(tools.map((item) => item.version.toString())),
      instructions: version(role),
      capabilities: version([features, route.capabilities]),
      authorization: version(route.authorizationRef),
      route: version(route.routeRef),
    },
  });
}

export async function storePlan(
  db: LobeChatDatabase,
  turnId: string,
  branchId: string,
  plan: Plan,
  hostContext?: string,
) {
  const encoded = encode(PlanSchema, plan);
  await db
    .insert(agentLoopPlans)
    .values({
      turnId,
      branchId,
      causeId: plan.causeId,
      plan: encoded,
      digest: sha256(encoded),
      hostContext,
    })
    .onConflictDoUpdate({
      target: agentLoopPlans.turnId,
      set: { plan: encoded, digest: sha256(encoded) },
    });
}

export async function switchRoute(turn: LockedTurn, plan: Plan, model: string, provider: string) {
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
  const route = await resolveRoute(db, row, provider, model, plan.route?.optionsJson);
  plan.route = route;
  plan.versions.route = version(route.routeRef);
  plan.versions.authorization = version(route.authorizationRef);
  plan.versions.capabilities = version([plan.features, route.capabilities]);
  await storePlan(db, row.id, turn.state.branchId, plan);
}
