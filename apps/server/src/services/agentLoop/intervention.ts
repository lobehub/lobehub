import {
  checkToolIntervention,
  DEFAULT_SECURITY_BLACKLIST,
  unavailableIntervention,
} from '@lobechat/agent-runtime';
import { dynamicInterventionAudits } from '@lobechat/builtin-tools/dynamicInterventionAudits';
import {
  type ExtendedHumanInterventionConfig,
  ExtendedHumanInterventionConfigSchema,
  type UserInterventionConfig,
  UserInterventionConfigSchema,
  type UserToolConfig,
} from '@lobechat/types';

import type { Plan, ToolCall, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { mergeContinuationUserInterventionConfig } from '@/server/routers/lambda/aiAgent/continuationInterventionConfig';

import { serverInterventionAudits } from '../agentRuntime/AgentRuntimeService/serverInterventionAudits';
import type { InternalExecAgentParams } from '../aiAgent/types';
import type { LockedTurn } from './state';
import { isCatalogTool } from './toolActivation';

/** Visitor consent belongs to the visitor. A missing visitor preference cannot
 * grant the creator's tools the headless default used by unattended jobs. */
export function interventionFor(
  params: Pick<InternalExecAgentParams, 'shareGate' | 'userInterventionConfig'>,
): UserInterventionConfig {
  return (
    params.userInterventionConfig ?? { approvalMode: params.shareGate ? 'manual' : 'headless' }
  );
}

export function frozenIntervention(plan: Pick<Plan, 'interventionJson'>): UserInterventionConfig {
  return plan.interventionJson
    ? UserInterventionConfigSchema.parse(JSON.parse(plan.interventionJson))
    : { approvalMode: 'headless' };
}

export function toolIntervention(
  tool: ToolDefinition,
): ExtendedHumanInterventionConfig | undefined {
  if (!tool.interventionJson) return tool.approvalRequired ? 'required' : undefined;
  const value = JSON.parse(tool.interventionJson);
  if (value === null) return;
  // Some legacy manifests spell the overridable policy 'require'.
  return ExtendedHumanInterventionConfigSchema.parse(value === 'require' ? 'required' : value);
}

export function continuedIntervention(
  inherited: UserInterventionConfig,
  persisted?: NonNullable<UserToolConfig['humanIntervention']>,
) {
  if (!persisted || inherited.approvalMode === 'auto-run' || inherited.approvalMode === 'headless')
    return inherited;
  return mergeContinuationUserInterventionConfig({
    inherited,
    persisted: { ...persisted, allowList: [...new Set(persisted.allowList)] },
  });
}

/** The definition contains the authorized rule. The decision is made against
 * the concrete call, including its parameters, at the registration boundary. */
export async function evaluateIntervention(
  plan: Plan,
  tool: ToolDefinition,
  call: ToolCall,
  turn?: LockedTurn,
) {
  const userConfig = frozenIntervention(plan);
  const { approvalMode } = userConfig;
  const config = toolIntervention(tool);
  const workingDirectory = plan.contextJson
    ? JSON.parse(plan.contextJson).workingDirectory
    : undefined;
  const required = await checkToolIntervention({
    apiName: tool.apiName,
    identifier: tool.namespace,
    arguments: call.argumentsJson,
    config,
    userConfig,
    known: plan.tools.some((t) => t.namespace === tool.namespace),
    dynamicInterventionAudits:
      turn && config && typeof config === 'object' && 'dynamic' in config
        ? serverInterventionAudits({
            db: turn.db,
            userId: turn.row.userId,
            workspaceId: turn.row.workspaceId,
            topicId: turn.row.topicId,
            trigger: turn.state.trigger,
          })
        : dynamicInterventionAudits,
    metadata: {
      securityBlacklist: DEFAULT_SECURITY_BLACKLIST,
      enabledToolIds: [...new Set(plan.tools.map((item) => item.namespace))],
      workingDirectory,
    },
  });

  if (!required) return { approvalMode, status: 'approved' as const };
  const visitor = !!turn?.state.agentShare;
  // Activation loads definitions that the creator granted. It has no other
  // effect, and each call of the activated tool keeps its own rule.
  if (visitor && isCatalogTool(tool)) return { approvalMode, status: 'approved' as const };
  // The visitor of a share has no card to answer.
  if (approvalMode === 'headless' || userConfig.unattended || visitor) {
    return { approvalMode, status: 'rejected' as const, ...unavailableIntervention };
  }
  return { approvalMode, status: 'pending' as const };
}
