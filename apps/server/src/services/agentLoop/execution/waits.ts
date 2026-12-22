import type { LoopViewSnapshot } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';

import { records } from '../execution';
import { acknowledge, alarmId } from '../work';

type Draft = Pick<LoopViewSnapshot, 'attemptId' | 'text' | 'context' | 'viewSeq'> & {
  publicSeq: number;
};
export type Wait = {
  deploymentId: string;
  epoch: number;
  digest: string;
  deadline: Date;
  seenSeq: number;
  turnId: string;
  parkId: string;
  waitFor: string[];
  parkedView: Draft | null;
};

type Waiting = Wait & { active: boolean; closed?: boolean };
export async function waitRecord(db: LobeChatDatabase, wait: Wait) {
  const store = records(db, wait.turnId);
  const prior = await store.get<Waiting>('wait', 'last');
  await store.mutate([
    { collection: 'wait', id: 'park:' + wait.parkId, data: wait.digest },
    { collection: 'wait', id: 'last', data: { ...wait, active: true }, version: prior?.version },
  ]);
}
export async function releaseWait(db: LobeChatDatabase, id: string, final = false) {
  const store = records(db, id);
  const prior = await store.get<Waiting>('wait', 'last');
  if (!prior || prior.data.closed || (!final && !prior.data.active)) return;
  await acknowledge(db, {
    id: alarmId(id, { kind: 'wait', parkId: prior.data.parkId, epoch: prior.data.epoch }),
    queue: 'delivery',
    turnId: id,
    lease: '',
  });
  if (final) return store.remove('wait', 'last', prior.version);
  await store.write('wait', 'last', { ...prior.data, active: false }, prior.version);
}
export async function readWait(db: LobeChatDatabase, id: string) {
  const wait = (await records(db, id).get<Waiting>('wait', 'last'))?.data;
  return wait && !wait.closed ? wait : undefined;
}
export async function waitDigest(db: LobeChatDatabase, turn: string, id: string) {
  return (await records(db, turn).get<string>('wait', 'park:' + id))?.data;
}
