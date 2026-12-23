import { clone } from '@bufbuild/protobuf';
import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import { isRecord } from '@lobechat/utils/object';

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
import { describeFailedCall, type FailedCall } from './deviceFailure';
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

const resultOf = (receipt: Receipt): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(receipt.resultJson);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
};
const resultContent = (receipt: Receipt) => {
  const content = resultOf(receipt)?.content;
  return typeof content === 'string' ? content : undefined;
};
/** Includes a call that the worker answered because it could not send it. */
const sentDirectly = (stored: StoredAction, receipt: Receipt) =>
  ['device', 'browser'].includes(stored.executor) || receipt.receiptId.startsWith('local-');

/** What is stored and shown to the model in place of the fields as sent. */
export type KeptResult = Partial<FailedCall>;

/** A device or a client sends its result without passing through the tools of
 * this host, so its length and the shape of its failure are applied when the
 * receipt arrives. Call this
 * before the turn is locked: archiving takes a lock on the agent and then one
 * on the topic, which other results of this turn can take at the same time. */
export async function prepareReceipt(
  db: LobeChatDatabase,
  config: LoopDeployment,
  target: { actionId: string; turnId: string },
  receipt: Receipt,
  authorize?: (turn: LockedTurn) => Promise<unknown>,
): Promise<KeptResult | undefined> {
  const result = resultOf(receipt);
  const failed = result?.success === false && receipt.status === 'failed';
  if (!result || (!failed && !resultContent(receipt))) return;
  bindRuntime(db, config);
  const stored = await readTool(db, target.turnId, target.actionId);
  if (
    !stored?.dispatchedAt ||
    stored.receipt ||
    !sentDirectly(stored, receipt) ||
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
  // The client ran its own tools in the previous engine too, and reports its
  // errors in the shape they are stored in.
  const failure =
    failed && stored.executor !== 'browser' ? describeFailedCall(result, tool) : undefined;
  const sent = resultContent(receipt);
  const content = failure?.content ?? sent;
  if (content === undefined) return;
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
  const kept: KeptResult = {
    ...(limited.content !== sent && { content: limited.content }),
    ...(failure && { error: failure.error }),
  };
  return Object.keys(kept).length ? kept : undefined;
}

/** The receipt that the host keeps. The digest of the action still covers the
 * result as it was sent, so a repeated delivery is recognized. */
export function withResult(receipt: Receipt, result?: KeptResult) {
  if (!result) return receipt;
  const kept = clone(ReceiptSchema, receipt);
  kept.resultJson = JSON.stringify({ ...JSON.parse(receipt.resultJson), ...result });
  kept.resultDigest = Buffer.from(sha256(kept.resultJson), 'hex');
  return kept;
}

/** The text that replaces the one in this delivery, if another one was kept. */
export function keptContent(stored: StoredAction, receipt: Receipt) {
  if (!stored.receipt || !sentDirectly(stored, receipt)) return;
  const kept = resultContent(decode(ReceiptSchema, stored.receipt));
  return kept === resultContent(receipt) ? undefined : kept;
}
