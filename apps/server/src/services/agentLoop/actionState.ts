import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { type LoopAction, loopActionSchema } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { toolCardId } from '@/database/models/agentTurn/messageLinks';
import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import {
  type Action,
  ActionSchema,
  ProposalSchema,
  ReceiptSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';

import { listTurnTools, readTool } from './execution/toolRequests';
import { decode, invalid, type LockedTurn } from './state';

export type StoredAction = Awaited<ReturnType<typeof lockAction>>;
export function asAction(row: StoredAction, receipt?: string | null) {
  const proposal = decode(ProposalSchema, row.proposal);
  proposal.ownerTurn = row.ownerTurn;
  return create(ActionSchema, {
    executor: row.executor,
    decisionContent: row.blockedContent,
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
  const actions = await listTurnTools(db, row.id);
  return actions
    .filter((item) => !pendingOnly || ['pending', 'approved', 'claimed'].includes(item.status))
    .map((action) => ({ action, receipt: action.receipt ?? null }));
}

// Browser grants and intervention requests both have a visible card. Resolve
// the immutable origin separately from the operation executing a late approval.
async function actionTurns(db: LobeChatDatabase, actionId: string) {
  const action = sql`${messages.metadata}->'loopAction'`;
  const rows = await db
    .select({
      owner: sql<string>`${action}->>'ownerTurn'`,
      origin: sql<string>`${action}->>'originTurn'`,
    })
    .from(messages)
    .where(
      and(
        eq(messages.id, toolCardId(actionId)),
        eq(messages.role, 'tool'),
        notTrashed(messages.isDeleted),
        sql`${action}->>'actionId'=${actionId}`,
      ),
    );
  if (rows.length !== 1 || !rows[0].origin || !rows[0].owner)
    throw new ConnectError('Action not found', Code.NotFound);
  return rows[0];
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
  const result = await readTool(db, row.id, actionId);
  if (!result) throw new ConnectError('Action not found', Code.NotFound);
  return result;
}
