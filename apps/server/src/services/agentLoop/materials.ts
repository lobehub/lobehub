import { CloudSandboxIdentifier } from '@lobechat/builtin-tool-cloud-sandbox';
import { isGoalPrompt } from '@lobechat/builtin-tool-goal';
import type { OperationSkillSet } from '@lobechat/context-engine';
import { agentShareDocumentAccessScope, ordinaryDocumentAccessScope } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { AgentModel } from '@/database/models/agent';

import { AgentDocumentsService } from '../agentDocuments';
import { deferUnusedSkillsTool } from '../aiAgent/pipeline/deferUnusedSkillsTool';
import {
  buildOperationSkillSet,
  collectSelectedSkillIds,
} from '../aiAgent/pipeline/operationSkillSet';
import { formatSelectedContext } from '../aiAgent/pipeline/persistSelectedContext';
import type { ToolDiscoveryResult } from '../aiAgent/pipeline/toolDiscovery';
import type { InternalExecAgentParams } from '../aiAgent/types';
import type { PlanDeps, PlanInput, PlanTurn } from './plan';

export function scopedDocuments(
  deps: PlanDeps,
  params: InternalExecAgentParams,
  input: PlanInput,
  topicId: string,
) {
  const { shareGate } = params;
  const scope = shareGate
    ? agentShareDocumentAccessScope({
        shareId: shareGate.shareId,
        topicId,
        visitorUserId: shareGate.visitorUserId,
      })
    : ordinaryDocumentAccessScope;
  return new AgentDocumentsService(
    deps.db,
    deps.userId,
    deps.workspaceId,
    input.agentConfig.visibility,
    scope,
  );
}

function unavailable(source: string): never {
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'A required ' + source + ' is unavailable or no longer authorized.',
  });
}

/** Resolve selected references before the single admission insert. The legacy
 * skill resolver and MessagesEngine own catalogue and prompt placement. */
export async function buildMaterials(
  deps: PlanDeps,
  params: InternalExecAgentParams,
  input: PlanInput,
  turn: PlanTurn,
  discovery?: ToolDiscoveryResult,
) {
  const { agentConfig: agent, resolvedAgentId } = input;
  const { db, userId, workspaceId, agentDocumentsService } = deps;
  if (params.exclusivePluginIds) return {};
  const selectedSkillIds = collectSelectedSkillIds(turn.priorMessages ?? [], [
    ...(input.inheritedSkillIds ?? []),
    ...(params.selectedSkillIds ?? []),
  ]);
  // A disabled skill from an old turn should disappear. Only an explicit
  // request on this turn requires the body to be available.
  if (discovery || selectedSkillIds.length) {
    const pool = await buildOperationSkillSet(
      {
        db,
        userId,
        workspaceId,
        agentDocumentsService,
        agentModel: new AgentModel(db, userId, workspaceId),
      },
      {
        agentConfig: agent,
        resolvedAgentId,
        agentPlugins: discovery?.agentPlugins ?? [],
        activeDeviceId: discovery?.activeDeviceId,
        executionPlan: discovery?.executionPlan,
        implicitBuiltinSkillIds: discovery?.implicitBuiltinSkillIds,
        cloudSandboxAvailable:
          discovery?.toolsResult?.enabledToolIds?.includes(CloudSandboxIdentifier),
        autoSkillIds: input.autoSkillIds ?? [],
        disabledPluginIds: input.disabledPluginIds ?? [],
        prompt: params.prompt,
        selectedSkillIds,
        shareGate: params.shareGate,
        taskId: input.operationTaskId,
        workspaceInit: { workspace: { instructions: [], skills: [] } },
      },
    );
    // The same resolved pool must drive both the skill catalogue and
    // callable APIs. Defer only on positive evidence of an empty pool.
    if (discovery && !input.historicalSkillCalls) {
      deferUnusedSkillsTool({
        agentChatConfig: agent.chatConfig,
        allMessages: turn.priorMessages ?? [],
        exclusivePluginIds: params.exclusivePluginIds,
        isGoalTurn: isGoalPrompt(params.prompt),
        isShareRun: Boolean(params.shareGate),
        operationSkillSet: pool,
        toolSet: {
          activatableToolIds: [],
          enabledToolIds: discovery.toolsResult.enabledToolIds,
          executorMap: discovery.toolExecutorMap,
          manifestMap: discovery.toolManifestMap,
          sourceMap: discovery.toolSourceMap,
          tools: discovery.tools,
        },
      });
    }
    for (const id of params.selectedSkillIds ?? []) {
      if (!pool?.skills.some((skill) => skill.identifier === id && skill.content?.trim()))
        unavailable('selected skill');
    }
    return { skills: pool };
  }
  return {};
}

export function selectedContext(
  params: InternalExecAgentParams,
  skills?: OperationSkillSet,
  discovery?: ToolDiscoveryResult,
  eligible: readonly { namespace: string }[] = [],
) {
  if (
    params.exclusivePluginIds ||
    (!params.selectedToolIds?.length && !params.selectedSkillIds?.length)
  )
    return;
  const namespaces = new Set(eligible.map((tool) => tool.namespace));
  return formatSelectedContext({
    message: {
      role: 'user',
      content: params.prompt,
      metadata: {
        selectedToolIds: params.selectedToolIds,
        selectedSkillIds: params.selectedSkillIds,
      },
    },
    skills: skills?.skills,
    manifests: Object.values(discovery?.toolManifestMap ?? {}).filter((item) =>
      namespaces.has(item.identifier),
    ),
  });
}
