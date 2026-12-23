import type { AgentShareVisitorContext } from '@lobechat/types';

import { UserModel } from '@/database/models/user';
import type { LobeChatDatabase } from '@/database/type';
import type { McpDispatch } from '@/libs/mcp/catalog';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { HeteroToolBridge, type HeteroToolRun } from '@/server/services/heteroToolBridge';

import { type LockedTurn, revoked } from '../state';

export function scopedRun({ row, state }: LockedTurn): HeteroToolRun {
  if (state.agentShare || !row.agentId || !row.topicId) revoked();
  return {
    agentId: row.agentId,
    billingAgentId: state.billingAgentId ?? row.agentId,
    groupId: row.chatGroupId ?? undefined,
    messageId: state.assistantMessageId,
    operationId: row.id,
    threadId: row.threadId ?? undefined,
    topicId: row.topicId,
    userId: row.userId,
    workspaceId: row.workspaceId ?? undefined,
  };
}

/** Resolve the installation and its credentials on every dispatch. The queue
 * never carries a session bearer, request headers or a model-provided URL. */
export async function executeConnector(
  db: LobeChatDatabase,
  { agentShareVisitor, ...run }: HeteroToolRun & { agentShareVisitor?: AgentShareVisitorContext },
  tool: ToolDefinition,
  args: string,
  dispatch: McpDispatch,
) {
  if (dispatch.device) {
    if (
      tool.executor !== 'device' ||
      tool.scopes[2] !== 'mcp.device.v1' ||
      tool.target !== dispatch.device.deviceId
    )
      revoked();
  } else if (tool.executor !== 'mcp' && tool.executor !== 'plugin') revoked();
  const expectedSource = tool.executor === 'plugin' ? tool.scopes[0] : 'mcp';
  if (
    expectedSource !== 'mcp' &&
    expectedSource !== 'composio' &&
    expectedSource !== 'lobehubSkill'
  )
    revoked();
  if ((tool.executor === 'plugin') === (expectedSource === 'mcp')) revoked();
  dispatch.signal.throwIfAborted();
  const settings = await new UserModel(db, run.userId).getUserSettings();
  const market = settings?.market;
  const marketAccessToken =
    market &&
    typeof market === 'object' &&
    'accessToken' in market &&
    typeof market.accessToken === 'string'
      ? market.accessToken
      : undefined;
  dispatch.signal.throwIfAborted();
  const bridge = new HeteroToolBridge(db, run, {
    agentShareVisitor,
    marketAccessToken,
    ...(tool.approvalRequired && {
      approvedConnector: { identifier: tool.namespace, api: tool.apiName },
    }),
  });
  return bridge.exec({
    expectedSource,
    dispatch:
      expectedSource === 'mcp' && !tool.approvalRequired && tool.readOnly
        ? { ...dispatch, requireReadOnly: true }
        : dispatch,
    identifier: tool.namespace,
    api: tool.apiName,
    arguments: JSON.parse(args.trim() || '{}'),
  });
}
