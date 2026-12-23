import { LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import { isShareToolApiGranted } from '@lobechat/const';
import type { AgentShareVisitorContext } from '@lobechat/types';

import { AgentShareModel } from '@/database/models/agentShare';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { AgentShareGate } from '../aiAgent/shareGate';
import { resolveShareVisitorDeviceAccess } from '../aiAgent/shareGate/deviceAccess';
import { isShareBlockedBuiltinDispatch } from '../aiAgent/shareGate/dispatch';
import { resolveEffectiveShareToolGrants } from '../aiAgent/shareGate/grants';
import type { HostSources } from './sources';
import { type LockedTurn, revoked } from './state';
import { isCatalogTool } from './toolActivation';

/** The share as it is now. The creator can change it, or remove this visitor
 * from the address book, while the turn runs. */
export async function currentShareGate({
  db,
  row,
  state,
}: LockedTurn): Promise<AgentShareGate | undefined> {
  if (!state.agentShare) return;
  const { shareId, visitorUserId } = state.agentShare;
  const share = await AgentShareModel.findByShareIdWithAccessCheck(db, shareId, visitorUserId);
  if (share.visibility !== 'link' || share.agentId !== row.agentId || share.ownerId !== row.userId)
    revoked();
  return {
    ...state.agentShare,
    canUseDevice: await resolveShareVisitorDeviceAccess(db, share, visitorUserId),
    shareConfig: share.shareConfig,
  };
}

export function shareVisitorContext({
  shareConfig,
  ...gate
}: AgentShareGate): AgentShareVisitorContext {
  return {
    ...gate,
    allowReadMemory: shareConfig.allowReadMemory,
    knowledgeBaseIds: [],
    skillGrants: shareConfig.skillGrants,
    toolGrants: shareConfig.toolGrants,
  };
}

/** What the visitor of this turn may do with a tool of the current plan. The
 * plan follows every change of the share, so its grants are current. The
 * address book is not a source of the plan and is read here. */
export async function visitorAccess(
  turn: LockedTurn,
  tool: ToolDefinition,
  sources: HostSources | undefined,
): Promise<{ allowed: boolean; context?: AgentShareVisitorContext }> {
  const gate = await currentShareGate(turn);
  if (!gate) return { allowed: true };
  const context = {
    ...shareVisitorContext(gate),
    // Tools granted through the Agent are listed only here.
    ...sources?.shareGrants,
  };
  return { allowed: allows(context, tool), context };
}

function allows(context: AgentShareVisitorContext, tool: ToolDefinition) {
  if (tool.executor === 'child' || tool.executor === 'code') return false;
  // An external agent runs on the device and nowhere else.
  if (tool.scopes[0] === 'delegated') return !!context.canUseDevice;
  const { apiName, namespace } = tool;
  const grants = resolveEffectiveShareToolGrants(context);
  // The directory search belongs to the activator. It has no grant of its own.
  if (isCatalogTool(tool)) return grants.has(LobeActivatorIdentifier);
  if (tool.scopes[1] === 'builtin')
    return !isShareBlockedBuiltinDispatch(context, namespace, apiName);
  return (
    (tool.executor !== 'device' || !!context.canUseDevice) &&
    isShareToolApiGranted(grants, namespace, apiName)
  );
}
