import { clone } from '@bufbuild/protobuf';
import { and, eq } from 'drizzle-orm';

import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { type Plan, PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { AgentService } from '../agent';
import { resolveRunAgentConfig } from '../aiAgent/pipeline/resolveRunAgentConfig';
import { createRunFacts } from '../aiAgent/runFacts';
import { applyShareGateToAgentConfig } from '../aiAgent/shareGate';
import { resolveShareAutoAgentGrants } from '../aiAgent/shareGate/autoGrants';
import { MarketService } from '../market';
import { lockChildApprovals } from './childApprovals';
import { frozenContext, instructionVersion } from './frozenContext';
import type { HistorySnapshot } from './historySnapshot';
import { frozenIntervention } from './intervention';
import { type PlanDeps, projectSources } from './plan';
import { readTurnHistory } from './planProjection';
import { planServices } from './planServices';
import { currentShareGate } from './shareTools';
import { bindToolGrants, type HostSources, version } from './sources';
import { type LockedTurn, revoked } from './state';
import type { Activation } from './toolActivation';

/** The original user, workspace, branch and visitor are fenced before each
 * refresh. Recreate short-lived service objects and credentials from that
 * scope. The serialized source descriptor contains only selection IDs. */
export async function resolvePlanScope(turn: LockedTurn, instructions?: string) {
  const { db, row } = turn;
  const { agentId, topicId, userId } = row;
  const workspaceId = row.workspaceId ?? undefined;
  if (!topicId || !agentId) revoked();
  let shareGate = await currentShareGate(turn);
  const scope = { db, userId, workspaceId };
  const senderTopic = !!shareGate || !!row.appContext?.channelBinding;
  const runFacts = createRunFacts(scope);
  const {
    agentConfig,
    agentSlug,
    resolvedAgentId,
    autoSkillIds,
    disabledPluginIds,
    shareGrantChatConfig,
  } = await resolveRunAgentConfig(
    {
      ...scope,
      includeShareVisitor: senderTopic,
      runFacts,
      resolveAgentConfigOrThrow: async (id) =>
        (await new AgentService(db, userId, workspaceId).getAgentConfig(id, runFacts)) ?? revoked(),
    },
    {
      identifier: agentId,
      instructions,
      appContext: {
        topicId,
        threadId: row.threadId ?? undefined,
        groupId: row.chatGroupId ?? undefined,
      },
      shareVisitorUserId: shareGate?.visitorUserId,
      throwIfExecutionAborted: async () => {},
    },
  );
  if (resolvedAgentId !== agentId) revoked();
  if (shareGate) applyShareGateToAgentConfig(agentConfig);
  const deps: PlanDeps = {
    ...planServices(scope, senderTopic),
    getMarketService: async () => {
      const market = (await runFacts.userSettings())?.market;
      const accessToken =
        market &&
        typeof market === 'object' &&
        'accessToken' in market &&
        typeof market.accessToken === 'string'
          ? market.accessToken
          : undefined;
      return new MarketService({ accessToken, userInfo: { userId } });
    },
  };
  // Resolve the grants that follow the Agent's own tools, as admission did.
  if (shareGate)
    shareGate = await resolveShareAutoAgentGrants(shareGate, {
      agent: {
        autoSkillIds,
        chatConfig: shareGrantChatConfig ?? agentConfig.chatConfig,
        createdAt: agentConfig.createdAt,
        disabledPluginIds,
        plugins: agentConfig.plugins,
      },
      db,
      listLobehubSkillProviderIds: async () =>
        (await deps.getMarketService(runFacts)).listLobehubSkillProviderIds(),
      userId,
      workspaceId,
    });
  const input = {
    agentConfig,
    agentSlug,
    resolvedAgentId,
    runFacts,
    autoSkillIds,
    disabledPluginIds,
    operationTaskId: row.taskId ?? undefined,
    throwIfExecutionAborted: async () => {},
  };
  return { deps, input, shareGate, topicId, agentId };
}

async function sourcePrompt(db: LobeChatDatabase, topicId: string, id?: string) {
  if (!id) return '';
  const [source] = await db
    .select({ content: messages.content })
    .from(messages)
    .where(and(eq(messages.id, id), eq(messages.topicId, topicId)));
  return source?.content ?? '';
}

export async function reproject(
  turn: LockedTurn,
  deployment: LoopDeployment,
  plan: Plan,
  sources: HostSources,
  activation?: Activation,
  keepContext = true,
  replacement?: Omit<HistorySnapshot, 'messages'>,
) {
  const { db, row, state } = turn;
  if (!plan.route) revoked();
  const { deps, input, shareGate, topicId, agentId } = await resolvePlanScope(
    turn,
    frozenContext(plan)?.instructions,
  );
  const userMessageId = row.appContext?.sourceMessageId;
  // The turn answers what it was admitted with. Reading the message or its
  // history again would mix in edits made while it runs.
  const history = replacement ?? (await readTurnHistory(db, row.id));
  // A summary can have taken in the message this turn answers.
  const prompt =
    history?.rows.find((item) => item.id === userMessageId)?.content ??
    (await sourcePrompt(db, topicId, userMessageId));
  return projectSources(
    deps,
    {
      agentId,
      appContext: {
        topicId,
        projectId: sources.projectId,
        threadId: row.threadId ?? undefined,
        groupId: row.chatGroupId ?? undefined,
      },
      ...sources.followUpSettings,
      additionalPluginIds: sources.additionalPluginIds,
      disableLocalSystem: sources.disableLocalSystem,
      disableTools: sources.disableTools,
      exclusivePluginIds: sources.exclusivePluginIds,
      fileIds: sources.fileIds,
      localDeviceId: sources.localDeviceId,
      requireDevice: sources.requireDevice,
      selectedSkillIds: sources.selectedSkillIds,
      selectedToolIds: sources.selectedToolIds,
      trigger: state.trigger,
      userInterventionConfig: frozenIntervention(plan),
      prompt,
      shareGate,
      instructions:
        frozenContext(plan)?.instructions ??
        plan.materials.find((item) => item.id === 'request')?.text,
    },
    {
      ...input,
      historicalSkillCalls: sources.historicalSkillCalls,
      inheritedSkillIds: sources.inheritedSkillIds,
      operationTaskId: sources.taskId,
    },
    {
      history,
      keepContext,
      receiver: { id: row.id, startedAt: row.startedAt },
      topicId,
      projectId: sources.projectId,
      userMessageId,
      assistantMessageId: state.assistantMessageId,
      model: plan.route.model,
      provider: plan.route.provider,
      requestTriggerMetadata: { trigger: state.trigger },
      canUseDevice: sources.canUseDevice && (!shareGate || shareGate.canUseDevice),
      deviceAccessReason: sources.deviceAccessReason,
      isFixedDeviceTarget: sources.isFixedDeviceTarget,
      effectiveRequestedDeviceId: sources.deviceId,
    },
    deployment,
    plan.gateway,
    sources.canUseSharedDevice,
    sources.canBindDirectory,
    sources,
    activation,
    plan,
  );
}

/** Recompile from the authorized selection, never from caller-supplied tools.
 * If any input no longer resolves to the approved version, Sync must
 * authorize and record the replacement before a worker can dispatch. */
export async function rebuild(turn: LockedTurn, seed: Plan, sources: HostSources, clock: string) {
  if (!turn.deployment || !seed.versions || seed.delegatedCall) revoked();
  const { materials, tools, contextJson } = await reproject(turn, turn.deployment, seed, sources);
  bindToolGrants(tools, clock);
  if (turn.state.child) lockChildApprovals(tools);
  const inherited = seed.materials.find((item) => item.id === 'parent-context');
  if (turn.state.child && inherited) materials.push(inherited);
  if (
    version(tools) !== seed.versions.tools ||
    instructionVersion(materials, contextJson) !== seed.versions.instructions
  )
    return;
  const plan = clone(PlanSchema, seed);
  plan.tools = tools;
  plan.materials = materials;
  plan.contextJson = contextJson;
  return plan;
}
