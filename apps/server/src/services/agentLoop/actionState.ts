import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { type LoopAction, loopActionSchema } from '@lobechat/types';
import { and, eq, inArray } from 'drizzle-orm';

import {
  actionColumns,
  actionKey,
  toolRequests,
  toolResults,
} from '@/database/models/agentTurn/toolRequests';
import type { LobeChatDatabase } from '@/database/type';
import {
  type Action,
  ActionSchema,
  ProposalSchema,
  ReceiptSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';

import { decode, invalid, type LockedTurn } from './state';

export type StoredAction = Awaited<ReturnType<typeof lockAction>>;
export function asAction(row: StoredAction, receipt?: string | null) {
  const proposal = decode(ProposalSchema, row.proposal);
  proposal.ownerTurn = row.ownerTurn;
  return create(ActionSchema, {
    executor: row.executor,
    proposal,
    receipt: receipt ? decode(ReceiptSchema, receipt) : undefined,
    status: row.status,
    version: BigInt(row.version),
    waitInTurn: row.waitInTurn,
  });
}

export function projectAction(action: Action): LoopAction {
  const { proposal, receipt } = action;
  if (!proposal?.call) invalid();
  return loopActionSchema.parse({
    actionId: proposal.actionId,
    argsDigest: Buffer.from(proposal.argsDigest).toString('hex'),
    arguments: proposal.call.argumentsJson,
    callId: proposal.call.id,
    deadlineMs: Number(proposal.deadlineMs),
    executor: action.executor,
    name: proposal.call.name,
    status: action.status === 'limited' ? 'rejected' : action.status,
    target: proposal.target,
    version: Number(action.version),
    result: receipt?.resultJson ? JSON.parse(receipt.resultJson) : undefined,
  });
}

export async function loadActions(turn: LockedTurn, pendingOnly = false) {
  const rows = await loadStoredActions(turn, pendingOnly);
  return rows.map(({ action, receipt }) => asAction(action, receipt));
}

export async function loadStoredActions({ db, row }: LockedTurn, pendingOnly = false) {
  const actions = await db
    .select({ action: actionColumns, receipt: toolResults.receipt })
    .from(toolRequests)
    .leftJoin(toolResults, eq(toolRequests.key, toolResults.id))
    .where(
      and(
        eq(toolRequests.ownerTurn, row.id),
        pendingOnly ? inArray(toolRequests.status, ['pending', 'approved', 'claimed']) : undefined,
      ),
    )
    .orderBy(toolRequests.createdAt, toolRequests.id);
  return actions;
}

async function actionTurns(db: LobeChatDatabase, actionId: string) {
  const [action] = await db
    .select({ owner: toolRequests.ownerTurn, origin: toolRequests.originTurn })
    .from(toolRequests)
    .where(eq(toolRequests.key, actionKey(actionId)));
  if (!action) throw new ConnectError('Action not found', Code.NotFound);
  return action;
}

export async function actionOwner(db: LobeChatDatabase, actionId: string) {
  return (await actionTurns(db, actionId)).owner;
}

// Approval belongs to the proposal. Only dispatch moves to the successor.
// Keep the same Redis identity and PG replay key across the transfer.
export async function decisionOwner(db: LobeChatDatabase, actionId: string) {
  return (await actionTurns(db, actionId)).origin;
}

export async function lockAction({ db, row }: LockedTurn, actionId: string) {
  const [result] = await db
    .select()
    .from(toolRequests)
    .where(and(eq(toolRequests.key, actionKey(actionId)), eq(toolRequests.ownerTurn, row.id)))
    .for('update');
  if (!result) throw new ConnectError('Action not found', Code.NotFound);
  return result;
}
