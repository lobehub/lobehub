import { clone } from '@bufbuild/protobuf';
import { and, eq, inArray } from 'drizzle-orm';

import { AgentShareModel } from '@/database/models/agentShare';
import { ConnectorModel } from '@/database/models/connector';
import { ConnectorToolModel } from '@/database/models/connectorTool';
import { MessageModel } from '@/database/models/message';
import { PluginModel } from '@/database/models/plugin';
import { agentLoopActions, messages } from '@/database/schemas';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { type Plan, PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { AgentService } from '../agent';
import { AgentDocumentsService } from '../agentDocuments';
import { resolveRunAgentConfig } from '../aiAgent/pipeline/resolveRunAgentConfig';
import { createRunFacts } from '../aiAgent/runFacts';
import { applyShareGateToAgentConfig } from '../aiAgent/shareGate';
import type { InternalExecAgentParams } from '../aiAgent/types';
import { ComposioService } from '../composio';
import { MarketService } from '../market';
import { expireAction } from './actions';
import { lockChildApprovals } from './childPolicy';
import { directoryFeature } from './deviceDirectory';
import { type PlanDeps, projectSources, storePlan } from './plan';
import { bindToolGrants, type HostSources, recordPlanChange, version } from './sources';
import { decode, type LockedTurn, revoked } from './state';
import type { Activation } from './toolActivation';
import { readPlanBundle } from './transaction';
import { workspaceDeviceFeature } from './workspaceDevice';

/** The original user, workspace, branch and visitor are fenced before each
 * refresh. Recreate short-lived service objects and credentials from that
 * scope. The serialized source descriptor contains only selection IDs. */
async function reproject(
  turn: LockedTurn,
  deployment: LoopDeployment,
  plan: Plan,
  sources: HostSources,
  activation?: Activation,
) {
  const { db, row, state } = turn;
  const { agentId, topicId, userId } = row;
  const workspaceId = row.workspaceId ?? undefined;
  if (!topicId || !agentId || !plan.route) revoked();
  let shareGate: InternalExecAgentParams['shareGate'];
  if (state.agentShare) {
    const { shareId, visitorUserId } = state.agentShare;
    const share = await AgentShareModel.findByShareIdWithAccessCheck(db, shareId, visitorUserId);
    if (share.visibility !== 'link' || share.agentId !== agentId || share.ownerId !== userId)
      revoked();
    shareGate = { ...state.agentShare, shareConfig: share.shareConfig, canUseDevice: false };
  }
  const scope = { db, userId, workspaceId };
  const runFacts = createRunFacts(scope);
  const { agentConfig, agentSlug, resolvedAgentId, autoSkillIds, disabledPluginIds } =
    await resolveRunAgentConfig(
      {
        ...scope,
        includeShareVisitor: !!shareGate,
        runFacts,
        resolveAgentConfigOrThrow: async (id) =>
          (await new AgentService(db, userId, workspaceId).getAgentConfig(id, runFacts)) ??
          revoked(),
      },
      {
        identifier: agentId,
        appContext: { topicId, threadId: row.threadId ?? undefined },
        shareVisitorUserId: shareGate?.visitorUserId,
        throwIfExecutionAborted: async () => {},
      },
    );
  if (resolvedAgentId !== agentId) revoked();
  if (shareGate) applyShareGateToAgentConfig(agentConfig);
  const deps: PlanDeps = {
    ...scope,
    agentDocumentsService: new AgentDocumentsService(db, userId, workspaceId),
    composioService: new ComposioService(scope),
    connectorModel: new ConnectorModel(db, userId, workspaceId),
    connectorToolModel: new ConnectorToolModel(db, userId, workspaceId, { agentRun: true }),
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
    messageModel: new MessageModel(db, userId, workspaceId, undefined, {
      includeShareVisitor: !!shareGate,
    }),
    pluginModel: new PluginModel(db, userId, workspaceId),
  };
  const userMessageId = row.appContext?.sourceMessageId;
  const [source] = userMessageId
    ? await db
        .select({ content: messages.content })
        .from(messages)
        .where(and(eq(messages.id, userMessageId), eq(messages.topicId, topicId)))
    : [];
  return projectSources(
    deps,
    {
      agentId,
      appContext: { topicId, threadId: row.threadId ?? undefined },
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
      prompt: source?.content ?? '',
      shareGate,
      instructions: plan.materials.find((item) => item.id === 'request')?.text,
    },
    {
      agentConfig,
      agentSlug,
      resolvedAgentId,
      runFacts,
      autoSkillIds,
      disabledPluginIds,
      historicalSkillCalls: sources.historicalSkillCalls,
      inheritedSkillIds: sources.inheritedSkillIds,
      operationTaskId: sources.taskId,
      throwIfExecutionAborted: async () => {},
    },
    {
      topicId,
      userMessageId,
      assistantMessageId: state.assistantMessageId,
      model: plan.route.model,
      provider: plan.route.provider,
      requestTriggerMetadata: { trigger: state.trigger },
      canUseDevice: sources.canUseDevice && !shareGate,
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
  );
}

async function expireChangedGrants(turn: LockedTurn, plan: Plan) {
  const pending = await turn.db
    .select({ id: agentLoopActions.id, proposal: agentLoopActions.proposal })
    .from(agentLoopActions)
    .where(
      and(
        eq(agentLoopActions.ownerTurn, turn.row.id),
        inArray(agentLoopActions.status, ['pending', 'approved']),
      ),
    );
  const stale = pending.flatMap((row) => {
    const proposal = decode(ProposalSchema, row.proposal);
    return plan.tools.some(
      (tool) =>
        tool.name === proposal.call?.name &&
        tool.target === proposal.target &&
        tool.version === proposal.definitionVersion,
    )
      ? []
      : [row.id];
  });
  if (stale.length) await expireAction(turn, stale, true);
}

export async function refreshPlan(
  turn: LockedTurn,
  deployment: LoopDeployment,
  activation?: Activation,
  bundle?: Awaited<ReturnType<typeof readPlanBundle>>,
) {
  const {
    plan: previous,
    sources,
    snapshot,
    changed,
    clock,
  } = bundle ?? (await readPlanBundle(turn));
  if (activation && changed) revoked();
  if ((!changed && !activation) || !sources) return previous;
  // A running delegate owns a frozen lease. Never reinterpret it as an LLM
  // plan or replace its arguments after the device has begun work.
  if (previous.delegatedCall) return previous;
  const { db, row, state } = turn;
  if (!state.branchId || !previous.versions || !previous.route) revoked();
  const { materials, tools, deviceDirectory } = await reproject(
    turn,
    deployment,
    previous,
    sources,
    activation,
  );
  if (activation && !activation.changed) return previous;
  sources.deviceDirectory = deviceDirectory;
  bindToolGrants(tools, clock);
  if (turn.state.child) lockChildApprovals(tools);
  const inherited = previous.materials.find((item) => item.id === 'parent-context');
  if (turn.state.child && inherited) materials.push(inherited);
  const plan = clone(PlanSchema, previous);
  plan.tools = tools;
  plan.materials = materials;
  const features = previous.features.filter(
    (f) =>
      ![
        'tools.v1',
        'actions.v1',
        'device.v1',
        'child.v1',
        'code.v1',
        'mcp.device.v1',
        workspaceDeviceFeature,
        directoryFeature,
      ].includes(f),
  );
  if (tools.length) features.push('actions.v1', 'tools.v1');
  if (tools.some((tool) => tool.executor === 'device')) features.push('device.v1');
  if (tools.some((tool) => !!tool.deviceOwnerId)) features.push(workspaceDeviceFeature);
  if (deviceDirectory) features.push(directoryFeature);
  if (tools.some((tool) => tool.executor === 'child')) features.push('child.v1');
  if (tools.some((tool) => tool.executor === 'code')) features.push('code.v1');
  if (tools.some((tool) => tool.scopes[2] === 'mcp.device.v1')) features.push('mcp.device.v1');
  plan.features = features;
  plan.versions = {
    ...previous.versions,
    tools: version(tools),
    instructions: version(materials),
    policy: version(snapshot),
    capabilities: version([features, previous.route.capabilities]),
  };
  sources.projectedModel = [previous.route.provider, previous.route.model];
  sources.snapshot = snapshot;
  await recordPlanChange(
    db,
    row.id,
    plan,
    sources,
    state.acceptedSeq + (activation ? 1 : 0),
    previous,
  );
  await storePlan(db, row.id, state.branchId, plan, undefined, sources);
  if (plan.versions.tools !== previous.versions.tools) await expireChangedGrants(turn, plan);
  return plan;
}
