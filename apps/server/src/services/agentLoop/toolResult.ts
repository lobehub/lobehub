import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';

import { AgentModel } from '@/database/models/agent';
import type { LobeChatDatabase } from '@/database/type';
import type { Plan, ToolCall, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { HeteroToolRun } from '../heteroToolBridge';
import { archiveToolResultIfNeeded } from '../toolExecution/archiveToolResult';

/** Only a run with the documents tool can page through an archived result. */
export const canReadArchive = (plan: Plan) =>
  plan.tools.some((tool) => tool.namespace === AgentDocumentsIdentifier);

/** Shorten a long result to the length set on the agent, and archive the full
 * text for a run that can read it. The model, the tool card and later turns all
 * receive this text, so it is applied once, before the receipt exists. */
export async function limitResult<T extends { content?: string }>(
  db: LobeChatDatabase,
  run: HeteroToolRun,
  source: { tool: ToolDefinition; call: Pick<ToolCall, 'id'>; readable: boolean },
  result: T,
): Promise<T> {
  if (!result.content) return result;
  const policy = await new AgentModel(db, run.userId, run.workspaceId).getAgentToolPolicy(
    run.agentId,
  );
  const { content } = await archiveToolResultIfNeeded({
    agentId: run.agentId,
    apiName: source.tool.apiName,
    canReadArchive: source.readable,
    content: result.content,
    identifier: source.tool.namespace,
    limit: policy?.chatConfig?.toolResultMaxLength,
    serverDB: db,
    toolCallId: source.call.id,
    topicId: run.topicId,
    userId: run.userId,
    workspaceId: run.workspaceId,
  });
  return content === result.content ? result : { ...result, content };
}
