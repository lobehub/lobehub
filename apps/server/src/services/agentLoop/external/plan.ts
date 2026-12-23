import { randomUUID } from 'node:crypto';

import { create, toBinary } from '@bufbuild/protobuf';
import { shareVisitorContextPrompt } from '@lobechat/heterogeneous-agents';
import {
  getWorkingDirSessionPath,
  isManagedCloudDevice,
  isWorkingDirectorySelectionFixed,
  LocalExecutionHeterogeneousAgentTypeSchema,
  resolveHeterogeneousProviderTopicModel,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq, sql } from 'drizzle-orm';

import { DeviceModel } from '@/database/models/device';
import { TopicModel } from '@/database/models/topic';
import { agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { readableOperationSource } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type Plan,
  RouteSchema,
  type ToolCall,
  ToolCallSchema,
  ToolDefinitionSchema,
} from '@/server/modules/AgentLoop/proto/plan_pb';

import type { TurnSetupResult } from '../../aiAgent/pipeline/turnSetup';
import { resolveDeviceWorkingDirectoryConfig } from '../../aiAgent/resolveDeviceWorkingDirectory';
import type { InternalExecAgentParams } from '../../aiAgent/types';
import type { Acceptance } from '../accept';
import { version } from '../sources';
import { revoked, type Scope, scopeKey, sha256 } from '../state';

function unavailable(): never {
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'This external agent requires a supported signed-in CLI on its own Go gateway device.',
  });
}

export const delegatedCallId = (turnId: string) => 'delegate-' + sha256(turnId).slice(0, 32);

/** An external agent owns sampling. Its dispatch is constructed entirely by
 * the host, never by a model, and has no general-purpose command surface. */
export async function prepareExternal(
  db: LobeChatDatabase,
  scope: Scope,
  turnId: string,
  config: LoopDeployment,
  params: InternalExecAgentParams,
  input: Acceptance,
  turn: TurnSetupResult,
) {
  if (!turn.isHeteroAgent) return;
  const provider = turn.heterogeneousProvider;
  const deviceId = turn.effectiveRequestedDeviceId ?? turn.topicBoundDeviceId;
  const agentType = LocalExecutionHeterogeneousAgentTypeSchema.safeParse(turn.heteroType);
  const { agentConfig, resolvedAgentId } = input;
  if (
    !agentType.success ||
    !turn.canUseDevice ||
    !deviceId ||
    !turn.userMessageId ||
    !config.LOOP_DEVICE_GATEWAY_URL ||
    !config.LOOP_DEVICE_RECEIPT_TOKEN ||
    params.files?.length ||
    params.resume ||
    params.appContext?.threadId ||
    params.loopSource?.kind === 'child' ||
    provider?.authMode === 'api' ||
    provider?.apiConfig ||
    provider?.command ||
    provider?.args?.length ||
    Object.keys(provider?.env ?? {}).length ||
    provider?.platformAgentId ||
    provider?.externalAgentId ||
    ['sandbox', 'none'].includes(agentConfig.agencyConfig?.executionTarget ?? 'auto')
  )
    unavailable();
  const { userId } = scope,
    workspaceId = scope.workspaceId ?? undefined;
  const devices = new DeviceModel(db, userId, workspaceId);
  const device = workspaceId
    ? await devices.findWorkspaceDeviceById(deviceId)
    : await devices.findPersonalByDeviceId(deviceId);
  if (!device || device.userId !== userId || isManagedCloudDevice(device)) unavailable();
  const visitorUserId = params.shareGate?.visitorUserId;
  const topic = await new TopicModel(db, userId, workspaceId, undefined, {
    includeShareVisitor: !!visitorUserId,
  }).findById(turn.topicId);
  if (
    !topic ||
    topic.agentId !== resolvedAgentId ||
    (topic.senderId ?? undefined) !== visitorUserId
  )
    revoked();
  const dir = resolveDeviceWorkingDirectoryConfig({
    deviceDefaultCwd: device.defaultCwd,
    deviceId,
    devicePlatform: device.platform,
    fixedToAgentDirectory: isWorkingDirectorySelectionFixed(agentConfig.agencyConfig),
    initialWorkingDirectory: params.appContext?.initialTopicMetadata?.workingDirectory,
    initialWorkingDirectoryConfig: params.appContext?.initialTopicMetadata?.workingDirectoryConfig,
    repos: topic.metadata?.repos ?? params.appContext?.initialTopicMetadata?.repos,
    topicDeviceId: topic.metadata?.boundDeviceId,
    topicWorkingDirectory: topic.metadata?.workingDirectory,
    topicWorkingDirectoryConfig: topic.metadata?.workingDirectoryConfig,
    workingDirByDevice: agentConfig.agencyConfig?.workingDirByDevice,
  });
  const cwd = getWorkingDirSessionPath(dir);
  // A new topic stores the provider's resolved default immediately. Include
  // that same selection in the first lease and subsequent resume bindings.
  const model =
    turn.pinnedHeterogeneousTopicModel?.model ??
    (provider && resolveHeterogeneousProviderTopicModel(provider)?.model) ??
    provider?.model;
  const binding = sha256(
    JSON.stringify([
      scopeKey(scope),
      userId,
      resolvedAgentId,
      deviceId,
      agentType.data,
      cwd,
      model,
    ]),
  );
  // Resume only the native session that produced this exact visible parent,
  // in the same account, provider and effective working directory.
  const link = sql`${messages.metadata}->'loopLink'`;
  const [previous] = await db
    .select({ native: sql<string | null>`${link}->'external'->>'sessionId'` })
    .from(messages)
    .innerJoin(agentOperations, sql`${agentOperations.id}=${link}->>'turnId'`)
    .where(
      and(
        sql`${messages.id}=(select parent_id from messages where id=${turn.userMessageId})`,
        eq(messages.userId, userId),
        eq(messages.topicId, turn.topicId),
        notTrashed(messages.isDeleted),
        eq(agentOperations.userId, userId),
        eq(agentOperations.topicId, turn.topicId),
        eq(agentOperations.status, 'done'),
        readableOperationSource(),
        sql`${link}->'external'->>'binding'=${binding}`,
      ),
    )
    .limit(1);
  const native = previous?.native;
  const resumeSessionId =
    typeof native === 'string' && /^[\w.-]{1,128}$/.test(native) ? native : undefined;
  const sessionId = randomUUID();
  const systemPrompt =
    [agentConfig.systemRole, params.shareGate && shareVisitorContextPrompt, provider?.systemContext]
      .filter(Boolean)
      .join('\n\n') || undefined;
  const args = {
    sessionId,
    agentType: agentType.data,
    prompt: params.prompt,
    ...(params.fileIds?.length && { fileIds: [...new Set(params.fileIds)] }),
    model,
    cwd,
    resumeSessionId,
    systemPrompt,
  };
  const argumentsJson = JSON.stringify(args);
  if (
    (!params.prompt.trim() && !params.fileIds?.length) ||
    Buffer.byteLength(argumentsJson) > 256 * 1024
  )
    unavailable();
  const timeoutMs = Math.min(params.timeLimitMs ?? 3_600_000, 3_600_000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) unavailable();
  const call = create(ToolCallSchema, {
    name: 'runAgent',
    id: delegatedCallId(turnId),
    argumentsJson,
  });
  const definition = {
    apiName: call.name,
    namespace: 'lobe-heterogeneous-agent',
    name: call.name,
    executor: 'device',
    waitInTurn: true,
    target: deviceId,
    timeoutMs: BigInt(timeoutMs),
    scopes: ['delegated'],
    schemaJson: '{"type":"object"}',
  };
  const tool = create(ToolDefinitionSchema, {
    ...definition,
    version: version([definition, binding]),
  });
  const route = create(RouteSchema, {
    model: model || turn.heteroType,
    provider: turn.heteroType,
    protocol: 'hetero',
    optionsJson: '{}',
    authorizationRef: binding,
    routeRef: sha256(JSON.stringify([binding, 'external'])),
    capabilities: ['text'],
    windowEstimated: true,
  });
  return {
    call,
    tool,
    route,
    sessionId,
    timeoutMs,
    head: {
      binding,
      deviceId,
      agentType: agentType.data,
      sessionId,
      assistantId: turn.assistantMessageId,
      tailId: turn.assistantMessageId,
      committedSeq: 0,
      lastStepIndex: 0,
    },
  };
}

export function verifyDelegation(plan: Plan, turnId: string, call: ToolCall | undefined) {
  if (
    !plan.delegatedCall ||
    !call ||
    plan.route?.protocol !== 'hetero' ||
    plan.tools.length !== 1 ||
    plan.tools[0].namespace !== 'lobe-heterogeneous-agent' ||
    plan.tools[0].executor !== 'device' ||
    call.name !== 'runAgent' ||
    call.id !== delegatedCallId(turnId) ||
    !Buffer.from(toBinary(ToolCallSchema, call)).equals(
      toBinary(ToolCallSchema, plan.delegatedCall),
    )
  )
    revoked();
}
