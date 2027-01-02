import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { type AgentState, resolveRunRootAgentId } from '@lobechat/agent-runtime';
import type { LobeToolManifest } from '@lobechat/context-engine';
import type {
  ApprovalSchema,
  CompressionSchema,
  DeviceSchema,
  SourceCheckSchema,
} from '@lobechat/proto/agent-runtime/input';
import { type Plan, PlanSchema } from '@lobechat/proto/agent-runtime/signal';
import {
  type CauseSchema,
  type EstimateContextRequest,
  EstimateContextRequestSchema,
  type StartRequest,
  StartRequestSchema,
} from '@lobechat/proto/agent-runtime/turn';
import type { RunEngineNote } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import { ServerCompressionTransport } from '@/server/modules/AgentRuntime/adapters/ServerCompressionTransport';
import { resolveRunActiveDeviceId } from '@/server/modules/AgentRuntime/executors/resolveRunActiveDeviceId';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { resolveProviderResponseApiMode } from '@/server/modules/ModelRuntime';
import type { AgentHook } from '@/server/services/agentRuntime/hooks';
import {
  isDeviceToolIdentifier,
  REMOTE_DEVICE_TOOL_IDENTIFIERS,
} from '@/server/services/aiAgent/deviceToolRegistry';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { timePart } from '@/server/utils/workTimings';

import { sealToolRun, toolRunFacts, withoutConnection } from '../host/runtime';
import { hasServerHook } from '../hostHooks';
import { inlineManifest, toolCatalog } from '../toolCatalog';
import type { CollectedRun } from './collect';
import type { Overheard } from './conversation';
import { buildMaterials } from './materials';
import { buildPolicy, mentionedIds } from './policy';
import { liveFacts } from './refresh';
import { repeatableTools } from './repeatable';
import { buildModelRoute, type RouteOwner, type RouteTarget } from './route';
import { mayUseOwnComputers } from './shareVisitor';

/** Hooks for what the engine does itself: a child's result for its parent, and its thread. */
const childHooks = new Set([
  'group-member-bridge',
  'sub-agent-bridge',
  'thread-completion',
  'thread-metadata-update',
]);
export const callerHooks = ({
  hooks = [],
  turnSource,
}: Pick<InternalExecAgentParams, 'hooks' | 'turnSource'>) =>
  turnSource?.kind === 'child' ? hooks.filter(({ id }) => !childHooks.has(id)) : hooks;

/** Where a turn belongs, as its rows were written. */
export interface TurnPlace {
  branchId: string;
  /** Why this engine has the turn. Only logged. */
  engineNote?: RunEngineNote;
  generation: number;
  historyRev: number;
  /** The parent's tool call a child answers. */
  parentDispatchId?: string;
}

/** Where the trace of a turn goes, if it is kept. */
export interface TurnTrace {
  tracePolicy: 'full' | 'off';
  traceRef: string;
}

export interface TurnLimitsInput {
  /** Only what the caller asked for, as epoch milliseconds. */
  deadlineMs?: number;
  /** When a child is stopped. */
  stopMs?: number;
}

export interface RequestInput {
  cause?: MessageInitShape<typeof CauseSchema>;
  db: LobeChatDatabase;
  deployment: GoAgentRuntimeDeployment;
  /** Types of the caller's hooks, stored or registered in this process. */
  hookTypes: string[];
  limits?: TurnLimitsInput;
  place: TurnPlace & TurnTrace;
  run: CollectedRun;
  /** Snapshots only this server's own store has. */
  snapshots: Record<string, string>;
  /** Who judges what the turn may still read, if not this server alone. */
  sourceCheck?: MessageInitShape<typeof SourceCheckSchema>;
}

const milliseconds = (value: number | undefined) => BigInt(Math.ceil(value ?? 0));

const watches = (hookTypes: string[], type: AgentHook['type']) =>
  hookTypes.includes(type) || hasServerHook(type);

/** Whether tool calls have to pass this server even when a device runs them. */
const isWatched = ({ origin, plan, world }: AgentState, hookTypes: string[]) =>
  watches(hookTypes, 'beforeToolCall') ||
  watches(hookTypes, 'afterToolCall') ||
  origin?.trigger === 'eval' ||
  !!plan?.eval ||
  !!world?.eval;

export function scopeOf({ origin, principal }: AgentState, place: TurnPlace) {
  const visitor = principal?.actor?.shareVisitor;
  if (!origin?.userId || !origin.agentId || !origin.topicId)
    throw new Error('A turn needs a user, an agent and a topic');
  return {
    agentId: origin.agentId,
    branchId: place.branchId,
    engineNote: place.engineNote && {
      by: place.engineNote.by,
      share: place.engineNote.share,
      percent: place.engineNote.percent,
    },
    generation: BigInt(place.generation),
    groupId: origin.groupId ?? undefined,
    historyRev: BigInt(place.historyRev),
    parentDispatchId: place.parentDispatchId,
    parentTurnId: origin.lineage?.parentOperationId ?? undefined,
    threadId: origin.threadId ?? undefined,
    topicId: origin.topicId,
    trigger: origin.trigger ?? '',
    userId: origin.userId,
    visitor: visitor && {
      agentId: visitor.agentId,
      allowReadMemory: !!visitor.allowReadMemory,
      canUseDevice: mayUseOwnComputers(visitor),
      shareId: visitor.shareId,
      userId: visitor.visitorUserId,
    },
    workspaceId: origin.workspaceId ?? undefined,
  };
}

/** The device calls go to, or none when this run may not use one. */
export function deviceOf(state: AgentState): MessageInitShape<typeof DeviceSchema> | undefined {
  const id = resolveRunActiveDeviceId(state);
  if (!id) return;
  const { platform, systemInfo } = state.binding?.device ?? {};
  return {
    id,
    infoJson: JSON.stringify({ platform, systemInfo }),
    workingDirectory: systemInfo?.workingDirectory,
  };
}

/**
 * The engine calls the device itself for these. It hands a call back when only
 * this server can make it. The one that picks a device runs here. A connector
 * can have the name of a built-in tool, and runs on its own server.
 */
const runsOnDevice = (id: string, manifest?: LobeToolManifest) =>
  isDeviceToolIdentifier(id) &&
  !REMOTE_DEVICE_TOOL_IDENTIFIERS.has(id) &&
  manifest?.type === 'builtin';

export function toolOf(state: AgentState, id: string) {
  const { executorMap, manifestMap, sourceMap } = state.operationToolSet!;
  return {
    executor: executorMap?.[id] ?? (runsOnDevice(id, manifestMap[id]) ? 'device' : ''),
    identifier: id,
    manifestJson: inlineManifest(withoutConnection(manifestMap[id])),
    source: sourceMap?.[id] ?? '',
  };
}

export async function toolsetOf(db: LobeChatDatabase, state: AgentState) {
  const tools = state.operationToolSet!;
  return {
    catalogHash: toolCatalog().hash,
    definitionsJson: JSON.stringify(tools.tools ?? []),
    device: deviceOf(state),
    enabledIds: tools.enabledToolIds,
    repeatable: await repeatableTools(db, state),
    tools: Object.keys(tools.manifestMap).map((id) => toolOf(state, id)),
  };
}

export function approvalOf(state: AgentState): MessageInitShape<typeof ApprovalSchema> {
  const { allowList, approvalMode, unattended } =
    state.principal?.policy?.userIntervention ?? state.userInterventionConfig ?? {};
  return { allowList, mode: approvalMode, unattended: unattended === true };
}

const ownerOf = (db: LobeChatDatabase, { origin }: AgentState): RouteOwner => ({
  db,
  userId: origin!.userId!,
  workspaceId: origin?.workspaceId ?? undefined,
});

export const mainModel = ({ built, state }: CollectedRun): RouteTarget => {
  const { model, modelFacts, provider } = state.modelRuntimeConfig!;
  return { executionModel: built.executionModel ?? model, model, modelFacts, provider };
};

/** What decides who pays for a request, the same for every model of the run. */
const billingOf = ({ operationId, origin, principal }: AgentState) => {
  return {
    agentShare: principal?.actor?.shareVisitor,
    billingAgentId: resolveRunRootAgentId(origin),
    clientIp: principal?.audit?.clientIp,
    operationId,
    topicId: origin?.topicId,
    trigger: origin?.trigger,
    userAgent: principal?.audit?.userAgent,
  };
};

export const routeOf = (db: LobeChatDatabase, state: AgentState, target: RouteTarget) =>
  buildModelRoute(ownerOf(db, state), target, billingOf(state));

/** The client that runs the models of the turn that only a device reaches. */
const executorOf = ({ host }: AgentState) =>
  host?.llmExecutor ? JSON.stringify(host.llmExecutor) : '';

type ContextRequest = Omit<RequestInput, 'cause' | 'limits' | 'place'>;

/** `TurnContext.materials_json`. */
async function materialsOf({ db, deployment, hookTypes, run }: Omit<ContextRequest, 'snapshots'>) {
  const { state } = run;
  const owner = ownerOf(db, state);
  const { provider } = state.modelRuntimeConfig!;
  const facts = toolRunFacts(state);
  const [apiMode, policy] = await Promise.all([
    timePart('apiMode', () =>
      resolveProviderResponseApiMode(db, owner.userId, provider, owner.workspaceId),
    ),
    timePart('policy', () =>
      buildPolicy(
        { ...owner, topicId: state.origin?.topicId, trigger: state.origin?.trigger },
        facts,
        mentionedIds(state.messages),
      ),
    ),
  ]);
  const materials = buildMaterials({
    ...run,
    apiMode,
    hosted: isWatched(state, hookTypes),
    policy,
  });
  const live = liveFacts(run, materials.input, policy);
  return {
    ...materials,
    toolRun: await sealToolRun(deployment, state.operationId, { ...facts, live }),
  };
}

const contextOf = async ({ snapshots, sourceCheck, ...input }: ContextRequest) => ({
  ...(input.run.assembled
    ? { firstMessagesJson: JSON.stringify(input.run.built.processedMessages) }
    : { fresh: true }),
  materialsJson: JSON.stringify(await materialsOf(input)),
  snapshotsJson: snapshots,
  sourceCheck,
});

const compressionOf = async (
  db: LobeChatDatabase,
  state: AgentState,
): Promise<MessageInitShape<typeof CompressionSchema>> => {
  const { userId, workspaceId } = ownerOf(db, state);
  const summarizer = await new ServerCompressionTransport(db, userId, workspaceId).resolveModel();
  return {
    enabled: state.world?.agent?.chatConfig?.enableContextCompression ?? true,
    // The route names what serves it.
    summaryModel: summarizer?.model,
    summaryRoute: summarizer && (await routeOf(db, state, summarizer)),
  };
};

/**
 * What a turn goes on with after somebody decided, where the previous engine
 * started another run. The conversation stays as the engine has it, with what
 * other members of the group added to it since.
 */
export async function buildPlan({
  db,
  deployment,
  hookTypes,
  overheard = [],
  run,
}: Omit<ContextRequest, 'snapshots'> & { overheard?: Overheard[] }): Promise<Plan> {
  const { state } = run;
  // Only the start has the conversation.
  const [{ input, storedMessages: _stored, ...materials }, route, compression, toolset] =
    await Promise.all([
      materialsOf({ db, deployment, hookTypes, run }),
      routeOf(db, state, mainModel(run)),
      compressionOf(db, state),
      toolsetOf(db, state),
    ]);
  const { messages: _messages, ...facts } = input;
  return create(PlanSchema, {
    compression,
    llmExecutorJson: executorOf(state),
    materialsJson: JSON.stringify({
      ...materials,
      input: facts,
      ...(overheard.length > 0 && { overheard }),
    }),
    maxLlmCalls: state.maxLlmCalls ?? 0,
    maxSteps: state.maxSteps ?? 0,
    resultMaxLength: state.world?.agent?.chatConfig?.toolResultMaxLength ?? 0,
    route,
    toolset: {
      ...toolset,
      catalogHash: '',
      tools: toolset.tools.map((tool) => ({
        ...tool,
        manifestJson: JSON.stringify(
          withoutConnection(state.operationToolSet!.manifestMap[tool.identifier]),
        ),
      })),
    },
  });
}

/** Everything the Go engine needs to run the turn by itself. */
export async function buildStartRequest(input: RequestInput): Promise<StartRequest> {
  const { cause, db, hookTypes, limits, place, run } = input;
  const { state } = run;
  const { maxLlmCalls, maxSteps, operationId: turnId, origin, world } = state;

  const [context, route, compression, toolset] = await Promise.all([
    timePart('materials', () => contextOf(input)),
    timePart('route', () => routeOf(db, state, mainModel(run))),
    timePart('compression', () => compressionOf(db, state)),
    timePart('toolset', () => toolsetOf(db, state)),
  ]);

  return create(StartRequestSchema, {
    approval: approvalOf(state),
    assistantMessageId: origin?.assistantMessageId,
    cause,
    compression,
    context,
    // The engine reads the live route from its gateway. This is what a gateway
    // of its own announces.
    gateway: {
      agentAuthority: 'go',
      agentRouteVersion: 1n,
      deviceAuthority: 'disabled',
      engine: 'go-v1',
      mode: 'standalone',
    },
    limits: {
      deadlineMs: milliseconds(limits?.deadlineMs),
      maxLlmCalls: maxLlmCalls ?? 0,
      maxSteps: maxSteps ?? 0,
      resultMaxLength: world?.agent?.chatConfig?.toolResultMaxLength ?? 0,
      stopMs: milliseconds(limits?.stopMs),
    },
    llmExecutorJson: executorOf(state),
    route,
    scope: scopeOf(state, place),
    // A child's parent shows how far it is.
    stepEvents: watches(hookTypes, 'afterStep') || !!origin?.lineage?.progressAnchor,
    toolset,
    trace: {
      captureSignals: true,
      prefix: place.traceRef,
      record: place.tracePolicy === 'full',
    },
    turnId,
    userMessageId: origin?.sourceMessageId,
  });
}

/** Measures a context without starting anything. */
export async function buildEstimateRequest(
  input: Omit<RequestInput, 'cause' | 'hookTypes' | 'limits' | 'place'> & {
    pendingActions?: number;
    place: TurnPlace;
  },
): Promise<EstimateContextRequest> {
  const { db, pendingActions, place, run } = input;
  // A conversation that has not begun has no topic yet.
  const origin = { ...run.state.origin, topicId: run.state.origin?.topicId || 'new' };
  const [context, route, toolset] = await Promise.all([
    contextOf({ ...input, hookTypes: [] }),
    routeOf(db, run.state, mainModel(run)),
    toolsetOf(db, run.state),
  ]);
  return create(EstimateContextRequestSchema, {
    context,
    pendingActions: pendingActions ?? 0,
    route,
    scope: scopeOf({ ...run.state, origin }, place),
    toolset,
  });
}
