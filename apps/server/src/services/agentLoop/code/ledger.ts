import type { LoopAction, LoopActionDecision } from '@lobechat/types';
import { and, eq, inArray } from 'drizzle-orm';
import pMap from 'p-map';

import { changeInteraction } from '@/database/models/agentTurn/interactions';
import {
  abortProxies,
  changeProxy,
  proxyKey,
  proxyRequests as calls,
  startProxy,
} from '@/database/models/agentTurn/proxyRequests';
import { actionKey, toolRequests as actions } from '@/database/models/agentTurn/toolRequests';
import type { LobeChatDatabase } from '@/database/type';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';

import { parseArgs } from '../actions';
import { lockAction, type StoredAction } from '../actionState';
import { decode, fenced, invalid, type LockedTurn, reused, revoked, sha256 } from '../state';
import { open, seal } from '../toolSessions/privateState';
import { active, lockSession } from '../toolSessions/state';
import { assertStillAuthorized, readCurrentPlan } from '../transaction';
import { codeName } from './definition';

export type CodeEffect = Readonly<{
  id: string;
  position: number;
  name: string;
  status: string;
  resultDigest?: string | null;
}>;
export const proxyId = (parent: string, position: number) =>
  'code_' + sha256(JSON.stringify([parent, position]));

export async function authorizedTools(turn: LockedTurn, action: StoredAction) {
  active(turn, action);
  if (turn.state.agentShare || action.executor !== 'code') revoked();
  await assertStillAuthorized(turn);
  const plan = await readCurrentPlan(turn);
  const proposal = decode(ProposalSchema, action.proposal);
  const root = plan.tools.find((t) => t.name === codeName && t.executor === 'code');
  if (
    !root ||
    !plan.features.includes('code.v1') ||
    proposal.call?.name !== codeName ||
    proposal.definitionVersion !== root.version
  )
    revoked();
  const enabled = root.scopes.slice(2);
  const proxies = plan.tools.filter(
    (t) => enabled.includes(t.name) && ['mcp', 'plugin'].includes(t.executor),
  );
  if (!proxies.length || proxies.length > 128 || proxies.length !== enabled.length) revoked();
  return proxies;
}

export async function addCall(
  turn: LockedTurn,
  action: StoredAction,
  tool: ToolDefinition,
  args: string,
  position: number,
) {
  const id = proxyId(action.id, position);
  const session = await lockSession(turn, action.id);
  if (
    !session ||
    session.kind !== 'code' ||
    session.phase !== 'executing' ||
    session.round !== position - 1 ||
    position > 8
  )
    fenced();
  parseArgs(args, tool.schemaJson);
  const pending = tool.approvalRequired;
  const now = new Date();
  await startProxy(turn.db, turn.row, {
    id,
    parentActionId: action.id,
    position,
    name: tool.name,
    definitionVersion: String(tool.version),
    argsDigest: sha256(args),
    sealedArguments: await seal(turn.state.deploymentId, id, 1, { args, target: tool.target }),
    status: pending ? 'pending' : 'claimed',
    version: 1,
    dispatchedAt: pending ? null : now,
  });
  await changeInteraction(turn.db, action.id, {
    round: position,
    phase: pending ? 'input' : 'executing',
    nextDue: pending ? session.deadline : session.nextDue,
    updatedAt: now,
  });
  return { id, pending };
}

async function unseal(
  turn: LockedTurn,
  item: { id: string; argsDigest: string; sealedArguments: string },
) {
  const args = await open<{ args: string; target: string }>(
    turn.state.deploymentId,
    item.id,
    1,
    item.sealedArguments,
  );
  if (sha256(args.args) !== item.argsDigest) revoked();
  return args;
}

export async function pendingCodeCalls(turn: LockedTurn, parents: LoopAction[]) {
  if (!parents.length) return [];
  const rows = await turn.db
    .select({
      id: calls.id,
      parent: calls.parentActionId,
      name: calls.name,
      argsDigest: calls.argsDigest,
      sealedArguments: calls.sealedArguments,
      version: calls.version,
    })
    .from(calls)
    .where(
      and(
        eq(calls.status, 'pending'),
        inArray(
          calls.parentKey,
          parents.map((parent) => actionKey(parent.actionId)),
        ),
      ),
    );
  return pMap(
    rows,
    async (item) => {
      const parent = parents.find((row) => row.actionId === item.parent);
      if (!parent) revoked();
      const { args, target } = await unseal(turn, item);
      return {
        actionId: item.id,
        argsDigest: item.argsDigest,
        arguments: args,
        deadlineMs: parent.deadlineMs,
        executor: 'code',
        callId: item.id,
        name: item.name,
        target,
        status: 'pending',
        parentActionId: item.parent,
        version: item.version,
      } satisfies LoopAction;
    },
    { concurrency: 8 },
  );
}

export async function proxyOwner(db: LobeChatDatabase, id: string) {
  const [item] = await db
    .select({ owner: actions.ownerTurn, parent: calls.parentActionId })
    .from(calls)
    .innerJoin(actions, eq(actions.key, calls.parentKey))
    .where(eq(calls.key, proxyKey(id)));
  if (!item) invalid();
  return item;
}

export async function decideProxy(
  turn: LockedTurn,
  parent: string,
  id: string,
  input: LoopActionDecision,
  userId: string,
) {
  const action = await lockAction(turn, parent);
  const current = await lockSession(turn, parent);
  if (!current || current.kind !== 'code' || turn.row.userId !== userId) revoked();
  const [item] = await turn.db
    .select({ version: calls.version, status: calls.status, decisionDigest: calls.decisionDigest })
    .from(calls)
    .where(and(eq(calls.key, proxyKey(id)), eq(calls.parentKey, actionKey(parent))))
    .for('update');
  if (!item) invalid();
  const digest = sha256(JSON.stringify([turn.row.id, userId, id, input]));
  const key = sha256(input.commandId);
  if (item.decisionDigest) {
    if (item.decisionDigest !== digest || current.responseDigests[key] !== digest) reused();
    return {
      acceptedSeq: Number(current.responseDigests['seq:' + key]),
      duplicate: true,
      turnId: turn.row.id,
    };
  }
  active(turn, action);
  if (
    current.phase !== 'input' ||
    item.status !== 'pending' ||
    item.version !== input.version ||
    current.deadline <= new Date()
  )
    fenced();
  const acceptedSeq = turn.state.acceptedSeq;
  const [decided] = await changeProxy(turn.db, id, 'pending', {
    status: input.decision === 'approve' ? 'approved' : 'rejected',
    decisionDigest: digest,
  });
  if (!decided) fenced();
  await changeInteraction(turn.db, parent, {
    responseDigests: {
      ...current.responseDigests,
      [key]: digest,
      ['seq:' + key]: String(acceptedSeq),
    },
    phase: 'queued',
    version: current.version + 1,
    nextDue: new Date(),
    updatedAt: new Date(),
  });
  turn.controlChanged = true;
  return { acceptedSeq, duplicate: false, turnId: turn.row.id };
}

export async function claimApproved(turn: LockedTurn, action: StoredAction, position: number) {
  const id = proxyId(action.id, position);
  const [item] = await turn.db
    .select({
      id: calls.id,
      name: calls.name,
      argsDigest: calls.argsDigest,
      sealedArguments: calls.sealedArguments,
      version: calls.version,
      status: calls.status,
      definitionVersion: calls.definitionVersion,
      dispatchedAt: calls.dispatchedAt,
    })
    .from(calls)
    .where(and(eq(calls.key, proxyKey(id)), eq(calls.parentActionId, action.id)))
    .for('update');
  if (!item || item.status !== 'approved' || item.dispatchedAt) fenced();
  const tool = (await authorizedTools(turn, action)).find((t) => t.name === item.name);
  if (!tool || !tool.approvalRequired || String(tool.version) !== item.definitionVersion) revoked();
  const { args, target } = await unseal(turn, item);
  if (tool.target !== target) revoked();
  parseArgs(args, tool.schemaJson);
  const now = new Date();
  const [claimed] = await changeProxy(turn.db, id, 'approved', {
    status: 'claimed',
    dispatchedAt: now,
  });
  if (!claimed) fenced();
  return { id, tool, args };
}

export async function completeProxy(
  turn: LockedTurn,
  id: string,
  status: 'completed' | 'failed' | 'unknown' | 'cancelled',
  digest?: string,
) {
  const [stored] = await changeProxy(turn.db, id, 'claimed', {
    status,
    resultDigest: digest ?? null,
  });
  if (!stored) fenced();
}

export async function abortOpenProxies(turn: LockedTurn, parent: string) {
  await abortProxies(turn.db, parent);
}

export async function codeHistory(turn: LockedTurn, parent: string): Promise<CodeEffect[]> {
  return turn.db
    .select({
      id: calls.id,
      position: calls.position,
      name: calls.name,
      status: calls.status,
      resultDigest: calls.resultDigest,
    })
    .from(calls)
    .where(eq(calls.parentKey, actionKey(parent)))
    .orderBy(calls.position);
}
