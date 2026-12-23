import { LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import { isShareToolApiGranted } from '@lobechat/const';
import type { AgentShareVisitorContext, UserInterventionConfig } from '@lobechat/types';

import { AgentShareModel } from '@/database/models/agentShare';
import type { Plan, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import { resolveEffectiveShareToolGrants } from '../aiAgent/shareGate/grants';
import { frozenIntervention, toolIntervention } from './intervention';
import { type LockedTurn, revoked } from './state';
import { isCatalogTool } from './toolActivation';

/** A visitor uses what the host runs: builtins and connectors. The browser,
 * the devices and the agents of the creator stay out of reach. A visitor
 * cannot decide on a card in this engine, so a tool that always waits for one
 * is not offered. A rule that depends on the arguments is checked per call. */
export function visitorMayUse(
  tool: ToolDefinition,
  { approvalMode }: Pick<UserInterventionConfig, 'approvalMode'>,
) {
  if (
    tool.executor !== 'mcp' &&
    tool.executor !== 'plugin' &&
    !(tool.executor === 'adapter' && tool.scopes[1] === 'builtin')
  )
    return false;
  if (!tool.approvalRequired) return true;
  const rule = toolIntervention(tool);
  if (rule && typeof rule === 'object' && 'dynamic' in rule)
    return (rule.dynamic.default ?? 'never') === 'never';
  return approvalMode === 'auto-run' && rule !== 'always';
}

/** Read the grants again for every call. The creator can withdraw a tool or
 * the whole share while the turn runs. */
export async function visitorContext(
  turn: LockedTurn,
  plan: Plan,
  tool: ToolDefinition,
): Promise<AgentShareVisitorContext | undefined> {
  const { db, row, state } = turn;
  if (!state.agentShare) return;
  const { shareId, visitorUserId } = state.agentShare;
  const share = await AgentShareModel.findByShareIdWithAccessCheck(db, shareId, visitorUserId);
  const { allowReadMemory, skillGrants, toolGrants } = share.shareConfig;
  const grants = resolveEffectiveShareToolGrants(share.shareConfig);
  if (
    share.visibility !== 'link' ||
    share.agentId !== row.agentId ||
    share.ownerId !== row.userId ||
    !visitorMayUse(tool, frozenIntervention(plan)) ||
    // The directory search belongs to the activator. It has no grant of its own.
    !(isCatalogTool(tool)
      ? grants.has(LobeActivatorIdentifier)
      : isShareToolApiGranted(grants, tool.namespace, tool.apiName))
  )
    revoked();
  return {
    ...state.agentShare,
    allowReadMemory,
    canUseDevice: false,
    knowledgeBaseIds: [],
    toolGrants,
    skillGrants,
  };
}
