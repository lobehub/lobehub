import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { type AgentState, resolveRunRootAgentId } from '@lobechat/agent-runtime';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { ApprovalSchema, DeviceSchema } from '@/server/modules/AgentLoop/proto/input_pb';
import {
  type CauseSchema,
  type EstimateContextRequest,
  EstimateContextRequestSchema,
  type StartRequest,
  StartRequestSchema,
} from '@/server/modules/AgentLoop/proto/turn_pb';
import { ServerCompressionTransport } from '@/server/modules/AgentRuntime/adapters/ServerCompressionTransport';
import { resolveRunActiveDeviceId } from '@/server/modules/AgentRuntime/executors/resolveRunActiveDeviceId';
import { resolveProviderResponseApiMode } from '@/server/modules/ModelRuntime';
import type { AgentHook } from '@/server/services/agentRuntime/hooks';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import { sealToolRun, toolRunFacts, withoutConnection } from '../host/runtime';
import { hasServerHook } from '../hostHooks';
import { inlineManifest, toolCatalog } from '../toolCatalog';
import { retentionDays } from '../traceDestination';
import type { CollectedRun } from './collect';
import { buildMaterials } from './materials';
import { buildPolicy, mentionedIds } from './policy';
import { liveFacts } from './refresh';
import { buildModelRoute, type RouteOwner, type RouteTarget } from './route';

/** Hooks for what the engine does itself: a child's result for its parent, and its thread. */
const childHooks = new Set([
  'group-member-bridge',
  'sub-agent-bridge',
  'thread-completion',
  'thread-metadata-update',
]);
export const callerHooks = ({
  hooks = [],
  loopSource,
}: Pick<InternalExecAgentParams, 'hooks' | 'loopSource'>) =>
  loopSource?.kind === 'child' ? hooks.filter(({ id }) => !childHooks.has(id)) : hooks;

/** Where a turn belongs, as its rows were written. */
export interface TurnPlace {
  branchId: string;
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
  deployment: LoopDeployment;
  /** Types of the caller's hooks, stored or registered in this process. */
  hookTypes: string[];
  limits?: TurnLimitsInput;
  place: TurnPlace & TurnTrace;
  run: CollectedRun;
  /** Snapshots only this server's own store has. */
  snapshots: Record<string, string>;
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
      canUseDevice: visitor.canUseDevice === true,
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
  const personal = state.principal?.actor?.deviceScope !== 'workspace';
  return {
    id,
    infoJson: JSON.stringify({ platform, systemInfo }),
    ownerId: personal ? state.origin?.userId : undefined,
    workingDirectory: systemInfo?.workingDirectory,
  };
}

export function toolOf(state: AgentState, id: string) {
  const { executorMap, manifestMap, sourceMap } = state.operationToolSet!;
  return {
    executor: executorMap?.[id] ?? '',
    identifier: id,
    manifestJson: inlineManifest(withoutConnection(manifestMap[id])),
    source: sourceMap?.[id] ?? '',
  };
}

export function toolsetOf(state: AgentState) {
  const tools = state.operationToolSet!;
  return {
    catalogHash: toolCatalog().hash,
    definitionsJson: JSON.stringify(tools.tools ?? []),
    device: deviceOf(state),
    enabledIds: tools.enabledToolIds,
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
  const { model, provider } = state.modelRuntimeConfig!;
  return { executionModel: built.executionModel ?? model, model, provider };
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

async function contextOf({
  db,
  deployment,
  hookTypes,
  run,
  snapshots,
}: Omit<RequestInput, 'cause' | 'limits' | 'place'>) {
  const { built, state } = run;
  const owner = ownerOf(db, state);
  const { provider } = state.modelRuntimeConfig!;
  const facts = toolRunFacts(state);
  const [apiMode, policy] = await Promise.all([
    resolveProviderResponseApiMode(db, owner.userId, provider, owner.workspaceId),
    buildPolicy(
      { ...owner, topicId: state.origin?.topicId, trigger: state.origin?.trigger },
      facts,
      mentionedIds(state.messages),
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
    firstMessagesJson: JSON.stringify(built.processedMessages),
    materialsJson: JSON.stringify({
      ...materials,
      toolRun: await sealToolRun(deployment, state.operationId, { ...facts, live }),
    }),
    snapshotsJson: snapshots,
    sourceIds: built.contextReplaySnapshot?.sourceIds ?? [],
  };
}

/** Everything the Go engine needs to run the turn by itself. */
export async function buildStartRequest(input: RequestInput): Promise<StartRequest> {
  const { cause, db, hookTypes, limits, place, run } = input;
  const { state } = run;
  const { maxSteps, operationId: turnId, origin, world } = state;
  const { userId, workspaceId } = ownerOf(db, state);
  const chatConfig = world?.agent?.chatConfig;
  const summarizer = await new ServerCompressionTransport(db, userId, workspaceId).resolveModel();

  const [context, route, summaryRoute] = await Promise.all([
    contextOf(input),
    routeOf(db, state, mainModel(run)),
    summarizer && routeOf(db, state, summarizer),
  ]);

  return create(StartRequestSchema, {
    approval: approvalOf(state),
    assistantMessageId: origin?.assistantMessageId,
    cause,
    compression: { enabled: chatConfig?.enableContextCompression ?? true, summaryRoute },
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
      maxSteps: maxSteps ?? 0,
      resultMaxLength: chatConfig?.toolResultMaxLength ?? 0,
      stopMs: milliseconds(limits?.stopMs),
    },
    route,
    scope: scopeOf(state, place),
    // A child's parent shows how far it is.
    stepEvents: watches(hookTypes, 'afterStep') || !!origin?.lineage?.progressAnchor,
    toolset: toolsetOf(state),
    trace: {
      captureSignals: true,
      prefix: place.traceRef,
      record: place.tracePolicy === 'full',
      retentionDays: retentionDays(),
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
  const [context, route] = await Promise.all([
    contextOf({ ...input, hookTypes: [] }),
    routeOf(db, run.state, mainModel(run)),
  ]);
  return create(EstimateContextRequestSchema, {
    context,
    pendingActions: pendingActions ?? 0,
    route,
    scope: scopeOf({ ...run.state, origin }, place),
    toolset: toolsetOf(run.state),
  });
}
