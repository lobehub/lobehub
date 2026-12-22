import { isDeepStrictEqual } from 'node:util';

import { create } from '@bufbuild/protobuf';
import { and, eq, inArray, lte } from 'drizzle-orm';

import { commands } from '@/database/models/agentTurn/commands';
import {
  actionColumns,
  actionKey,
  toolRequests,
  toolResults,
} from '@/database/models/agentTurn/toolRequests';
import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  type ModelMessage,
  ModelMessageSchema,
  type ModelResult,
  type RunRecord,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import { decode, fenced, type LockedTurn, sha256 } from './state';

type Entry = { message: ModelMessage; run?: RunRecord; iterationNo: number; toolStatus?: string };

export function policyNotice(reason: string) {
  if (reason === 'tool_call_repeat_limit')
    return 'Stopped because repeated tool calls made no progress.';
  if (reason === 'max_steps') return 'Stopped at the step limit for this run.';
}

// Tool results normally appear in the following request. After a policy stop
// or interruption there may be no such request. Only take results from the
// locked turn's accepted actions, never from a worker-supplied display string.
async function lastGroup({ db, row }: LockedTurn, run: RunRecord) {
  const calls = run.response?.toolCalls ?? [];
  const ids = run.actionIds;
  if (!ids.length) return [];
  if (ids.length !== calls.length || ids.length > 256) fenced();
  const records = await db
    .select({
      action: actionColumns,
      receipt: toolResults.receipt,
    })
    .from(toolRequests)
    .leftJoin(toolResults, eq(toolRequests.key, toolResults.id))
    .where(and(eq(toolRequests.ownerTurn, row.id), inArray(toolRequests.key, ids.map(actionKey))));
  const byId = new Map(records.map((item) => [item.action.id, item]));
  return calls.map((call, index) => {
    const id = ids[index];
    const stored = byId.get(id);
    if (!stored) fenced();
    const { action } = stored;
    const p = decode(ProposalSchema, action.proposal);
    if (p.actionId !== id || p.dispatchId !== action.dispatchId || p.call?.name !== call.name)
      fenced();
    if (p.call.argumentsJson !== call.argumentsJson) {
      try {
        if (!isDeepStrictEqual(JSON.parse(p.call.argumentsJson), JSON.parse(call.argumentsJson)))
          fenced();
      } catch {
        fenced();
      }
    }
    const reused = p.attemptId !== run.attemptId || p.call.id !== call.id;
    const receipt = stored.receipt ? decode(ReceiptSchema, stored.receipt) : undefined;
    if (
      receipt
        ? receipt.actionId !== id ||
          receipt.dispatchId !== action.dispatchId ||
          receipt.status !== action.status ||
          Buffer.from(receipt.resultDigest).toString('hex') !== sha256(receipt.resultJson)
        : action.status === 'completed'
    )
      fenced();
    const status =
      action.status === 'pending'
        ? 'pending_approval'
        : action.status === 'limited'
          ? 'rejected'
          : action.status;
    const unresolved = status === 'unknown' || status === 'claimed';
    const content =
      receipt?.resultJson ??
      JSON.stringify({
        actionId: id,
        status,
        ...(action.status === 'limited' && { reason: 'tool_call_budget_exceeded' }),
        ...(unresolved ? { state: { status }, success: false } : { executed: false }),
      });
    return {
      toolStatus: unresolved ? status : undefined,
      message: create(ModelMessageSchema, {
        id: id + (reused ? '/reuse-' + run.attemptId + '-' + index : '/' + action.version),
        parentId: run.attemptId,
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content,
      }),
    };
  });
}

// A terminal projection is not another model attempt. Keep attempt inputs,
// the submitted digest, model usage and execution trace untouched.
export async function closeHistory(turn: LockedTurn, result: ModelResult, entries: Entry[]) {
  const { row, state, db } = turn;
  if (!state.branchId || state.external || state.accessRevoked) return;
  const reason = result.finishReason;
  const explanation = result.errorMessage || state.stopRequested ? undefined : policyNotice(reason);
  if (
    !explanation &&
    !result.errorMessage &&
    !state.stopRequested &&
    !['error', 'interrupted', 'stopped', 'cancelled'].includes(reason)
  )
    return;

  const index = entries.findLastIndex(({ message }) => message.role === 'assistant');
  const last = entries[index];
  if (!last) return;
  const iterationNo = last.iterationNo;
  if (
    last.run &&
    last.message.toolCalls.length &&
    !entries.slice(index + 1).some(({ message }) => message.role === 'tool')
  ) {
    const tools = await lastGroup(turn, last.run);
    if (tools.length)
      entries.splice(index + 1, 0, ...tools.map((tool) => ({ ...tool, iterationNo })));
    // A malformed or over-budget proposal never registered. Keep the raw
    // provider output in the trace without inventing a tool in chat history.
    else last.message = create(ModelMessageSchema, { ...last.message, toolCalls: [] });
  }
  if (state.acceptedSeq > 1) {
    const seen = new Set(
      entries.filter(({ message }) => message.role === 'user').map(({ message }) => message.id),
    );
    const rows = await db
      .select({ wire: commands.command })
      .from(commands)
      .where(
        and(
          eq(commands.turnId, row.id),
          eq(commands.kind, 'steer'),
          lte(commands.seq, state.acceptedSeq),
        ),
      )
      .orderBy(commands.seq);
    for (const item of rows) {
      const command = decode(CommandSchema, item.wire);
      if (!command.messageId || command.kind !== 'steer') fenced();
      if (seen.has(command.messageId)) continue;
      seen.add(command.messageId);
      entries.push({
        iterationNo,
        message: create(ModelMessageSchema, {
          role: 'user',
          id: command.messageId,
          content: command.text,
        }),
      });
    }
  }
  if (index !== entries.length - 1) {
    entries.push({
      iterationNo,
      message: create(ModelMessageSchema, {
        role: 'assistant',
        content: explanation ?? '',
        id: 'terminal/' + iterationNo,
      }),
    });
  } else if (explanation) {
    last.message = create(ModelMessageSchema, {
      ...last.message,
      content: [last.message.content, explanation].filter(Boolean).join('\n\n'),
    });
  }
}
