import type { LoopActionStatus } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';

import { onlyBoundTurn, records } from '../execution';

type Call = {
  decisionDigest?: string;
  resultDigest?: string | null;
  id: string;
  parentActionId: string;
  position: number;
  name: string;
  definitionVersion: string;
  argsDigest: string;
  sealedArguments: string;
  status: LoopActionStatus;
  version: number;
  dispatchedAt: Date | null;
};

export async function startProxy(db: LobeChatDatabase, owner: { id: string }, input: Call) {
  await records(db, owner.id).write('proxy', input.id, input);
}
export const listProxies = async (db: LobeChatDatabase, turnId: string) =>
  (await records(db, turnId).list<Call>('proxy'))
    .map((r) => r.data)
    .sort((a, b) => a.position - b.position);
export const readProxy = async (db: LobeChatDatabase, turnId: string, id: string) =>
  (await records(db, turnId).get<Call>('proxy', id))?.data;
export async function changeProxy(
  db: LobeChatDatabase,
  id: string,
  expected: LoopActionStatus,
  patch: {
    decisionDigest?: string;
    dispatchedAt?: Date;
    resultDigest?: string | null;
    status: LoopActionStatus;
  },
) {
  const store = records(db, onlyBoundTurn(db));
  const old = await store.get<Call>('proxy', id);
  if (!old || old.data.status !== expected) return [];
  await store.write(
    'proxy',
    id,
    { ...old.data, ...patch, version: old.data.version + 1 },
    old.version,
  );
  return [{ id }];
}
export async function abortProxies(db: LobeChatDatabase, parent: string) {
  for (const item of await listProxies(db, onlyBoundTurn(db))) {
    if (item.parentActionId === parent && ['pending', 'approved', 'claimed'].includes(item.status))
      await changeProxy(db, item.id, item.status, {
        status: item.status === 'claimed' ? 'unknown' : 'cancelled',
      });
  }
}
