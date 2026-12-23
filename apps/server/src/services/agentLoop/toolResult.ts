import { clone } from '@bufbuild/protobuf';
import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';

import { AgentModel } from '@/database/models/agent';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  ProposalSchema,
  type Receipt,
  ReceiptSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import type { Plan, ToolCall, ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { HeteroToolRun } from '../heteroToolBridge';
import { archiveToolResultIfNeeded } from '../toolExecution/archiveToolResult';
import type { StoredAction } from './actionState';
import { bindRuntime } from './execution';
import { readTool } from './execution/toolRequests';
import { decode, type LockedTurn, sha256 } from './state';
import { readPlan, readTurn } from './transaction';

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

/** The tool has already run, and running it again could repeat its effects. If
 * the setting or the archive cannot be reached, only shorten the text. */
export async function limitFinished<T extends { content?: string }>(
  ...[db, run, source, result]: Parameters<typeof limitResult<T>>
): Promise<T> {
  try {
    return await limitResult(db, run, source, result);
  } catch (error) {
    console.error('[AgentLoop] Cannot archive a tool result', error);
    const { content } = await archiveToolResultIfNeeded({
      canReadArchive: false,
      content: result.content!,
    });
    return { ...result, content };
  }
}

const resultContent = (receipt: Receipt): string | undefined => {
  try {
    const content = JSON.parse(receipt.resultJson)?.content;
    return typeof content === 'string' ? content : undefined;
  } catch {
    return undefined;
  }
};
const sentDirectly = (stored: StoredAction) => ['device', 'browser'].includes(stored.executor);

/** A device or a client sends its result without passing through the tools of
 * this host, so the length is applied when the receipt arrives. Call this
 * before the turn is locked: archiving takes a lock on the agent and then one
 * on the topic, which other results of this turn can take at the same time. */
export async function shortenReceipt(
  db: LobeChatDatabase,
  config: LoopDeployment,
  target: { actionId: string; turnId: string },
  receipt: Receipt,
  authorize?: (turn: LockedTurn) => Promise<unknown>,
) {
  const content = resultContent(receipt);
  if (!content) return;
  bindRuntime(db, config);
  const stored = await readTool(db, target.turnId, target.actionId);
  if (
    !stored?.dispatchedAt ||
    stored.receipt ||
    !sentDirectly(stored) ||
    stored.dispatchId !== receipt.dispatchId
  )
    return;
  const turn = await readTurn(db, config, target.turnId);
  await authorize?.(turn);
  const { row, state } = turn;
  if (state.external || state.accessRevoked || !row.agentId || !row.topicId) return;
  const { call } = decode(ProposalSchema, stored.proposal);
  const plan = await readPlan(turn);
  const tool = plan.tools.find((item) => item.name === call?.name);
  if (!call || !tool) return;
  const limited = await limitResult(
    db,
    {
      agentId: row.agentId,
      operationId: row.id,
      topicId: row.topicId,
      userId: row.userId,
      workspaceId: row.workspaceId ?? undefined,
    },
    { call, readable: canReadArchive(plan), tool },
    { content },
  );
  return limited.content === content ? undefined : limited.content;
}

/** The receipt that the host keeps. The digest of the action still covers the
 * result as it was sent, so a repeated delivery is recognized. */
export function withContent(receipt: Receipt, content?: string) {
  if (content === undefined) return receipt;
  const kept = clone(ReceiptSchema, receipt);
  kept.resultJson = JSON.stringify({ ...JSON.parse(receipt.resultJson), content });
  kept.resultDigest = Buffer.from(sha256(kept.resultJson), 'hex');
  return kept;
}

/** The text that replaces the one in this delivery, if a shorter one was kept. */
export function keptContent(stored: StoredAction, receipt: Receipt) {
  if (!stored.receipt || !sentDirectly(stored)) return;
  const kept = resultContent(decode(ReceiptSchema, stored.receipt));
  return kept === resultContent(receipt) ? undefined : kept;
}
