import { readChannelRun } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { messages } from '@/database/schemas';

import type { StoredTool } from './execution/toolRequests';
import { type LockedTurn, sha256 } from './state';

type DeviceCall = Pick<StoredTool, 'dispatchId' | 'executor' | 'dispatchedAt' | 'status'>;

const unresolved = (call: DeviceCall) =>
  call.executor === 'device' && (call.status === 'claimed' || call.status === 'unknown');

const digest = (ids: string[]) => sha256(JSON.stringify(ids.sort()));

// Bind an uncertain Channel completion to the exact dispatched calls. A
// missing device record after Redis retirement cannot prove a process exited.
// External runs have no tool cards. Never infer their exit from transcript text.
export function channelDeviceDigest(turn: LockedTurn, tools: DeviceCall[]) {
  if (!readChannelRun(turn.row.metadata) || !tools.some(unresolved)) return;
  return digest(
    tools
      .filter((call) => call.executor === 'device' && (call.dispatchedAt || unresolved(call)))
      .map((call) => call.dispatchId),
  );
}

export async function hasUnconfirmedDevice(turn: LockedTurn, tools: DeviceCall[]) {
  const { db, row, state } = turn;
  if (tools.some(unresolved)) return true;
  if (state.commitId === 'execution-missing' && state.epoch > 0) return true;
  const expected = state.channelDeviceDigest;
  if (!expected) return false;
  const confirmed = tools
    .filter(
      (call) =>
        call.executor === 'device' &&
        call.dispatchedAt &&
        ['completed', 'failed', 'cancelled'].includes(call.status),
    )
    .map((call) => call.dispatchId);
  if (digest(confirmed) === expected) return false;
  if (!row.topicId || !row.agentId || state.accessRevoked) return true;
  // A late, authenticated receipt can outlive Redis on the tool card. A
  // transferred approval belongs to its receiving turn, not its origin.
  const card = sql`${messages.metadata}->'loopAction'`;
  const rows = await db
    .select({ id: sql<string>`${card}->>'dispatchId'` })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, row.topicId),
        eq(messages.agentId, row.agentId),
        eq(messages.role, 'tool'),
        sql`${messages.workspaceId} IS NOT DISTINCT FROM ${row.workspaceId}`,
        sql`${messages.threadId} IS NOT DISTINCT FROM ${row.threadId}`,
        row.workspaceId ? undefined : eq(messages.userId, row.userId),
        sql`${card}->>'ownerTurn'=${row.id}`,
        sql`${card}->>'executor'='device'`,
        sql`${card}->>'dispatched'='true'`,
        sql`${card}->>'status' in ('completed','failed','cancelled')`,
      ),
    );
  return digest(rows.map((item) => item.id)) !== expected;
}
