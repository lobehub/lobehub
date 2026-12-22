import type { LoopHandoff } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import type { ScheduleRequest } from '@/server/modules/AgentLoop/proto/dispatch_pb';

import { connection } from './execution';
import { sha256 } from './state';

export const alarmId = (
  turnId: string,
  handoff: Extract<LoopHandoff, { kind: 'wait' | 'action' }>,
) => 'deadline:' + sha256(JSON.stringify([turnId, handoff]));
export type Queue =
  | 'delivery'
  | 'signal'
  | 'admission'
  | 'tools'
  | 'cleanup'
  | 'checkpoint'
  | 'settlement'
  | 'notification'
  | 'recovery';
export type WorkKind =
  | 'receipt'
  | 'admission'
  | 'settle'
  | 'child-start'
  | 'child-complete'
  | 'child-cancel'
  | 'cancel-children'
  | 'hook'
  | 'signal'
  | 'followUp'
  | 'approval'
  | 'deadline'
  | 'watch'
  | 'snapshot'
  | 'purge'
  | 'session'
  | 'deleted'
  | 'repair'
  | 'final'
  | 'decision'
  | 'start'
  | 'parent-summary';
export type Work = {
  kind: WorkKind;
  generation?: number;
  acceptedSeq?: number;
  turnId: string;
  eventId: string;
  handoff?: LoopHandoff;
  occurredAt?: number;
  userId?: string;
  workspaceId?: string | null;
  actionId?: string;
  attempts?: number;
};
export type Pending = Work & {
  id: string;
  queue: Queue;
  lease: string;
  dueAtMs: number;
  afterCommit: boolean;
};

function parse(item: ScheduleRequest): Pending {
  const work: Work = JSON.parse(Buffer.from(item.payload).toString());
  if (work.turnId !== item.turnId || work.eventId !== item.id)
    throw new Error('Delivery identity mismatch');
  return {
    ...work,
    id: item.id,
    queue: item.queue as Queue,
    lease: item.lease,
    dueAtMs: Number(item.dueAtMs),
    afterCommit: item.afterCommit,
  };
}

export async function schedule(
  db: LobeChatDatabase,
  queue: Queue,
  work: Work,
  dueAtMs = 0,
  afterCommit = false,
  lease = '',
) {
  const { accepted } = await connection(db).dispatch.schedule({
    queue,
    turnId: work.turnId,
    id: work.eventId,
    payload: Buffer.from(JSON.stringify(work)),
    dueAtMs: BigInt(Math.trunc(dueAtMs)),
    afterCommit,
    lease,
  });
  return accepted;
}

export async function claim(
  db: LobeChatDatabase,
  queue: Queue,
  limit: number,
  leaseMs = 30000,
  turnId?: string,
  id?: string,
  inspectOnly = false,
  timeoutMs?: number,
) {
  const { items } = await connection(db).dispatch.due(
    { queue, limit, leaseMs, turnId, id, inspectOnly },
    { timeoutMs },
  );
  return items.map(parse);
}

export async function peek(
  db: LobeChatDatabase,
  queue: Queue,
  turnId: string,
  id: string,
  timeoutMs?: number,
) {
  return (await claim(db, queue, 1, 0, turnId, id, true, timeoutMs))[0] as Pending | undefined;
}

export async function acknowledge(
  db: LobeChatDatabase,
  item: Pick<Pending, 'turnId' | 'queue' | 'id' | 'lease'>,
) {
  const { accepted } = await connection(db).dispatch.cancel({
    id: item.id,
    turnId: item.turnId,
    queue: item.queue,
    lease: item.lease,
  });
  return accepted;
}

export function retry(
  db: LobeChatDatabase,
  event: Pending,
  nextAt?: number,
  update?: Partial<Pick<Work, 'handoff' | 'occurredAt'>>,
) {
  if (!event.lease) throw new Error('Unclaimed delivery');
  const { id: _id, queue, lease, dueAtMs: _due, afterCommit, ...body } = event;
  const attempts = (body.attempts ?? 0) + 1;
  return schedule(
    db,
    queue,
    { ...body, ...update, attempts },
    nextAt ?? Date.now() + Math.min(120000, 1000 * 2 ** Math.min(attempts, 7)),
    afterCommit,
    lease,
  );
}
