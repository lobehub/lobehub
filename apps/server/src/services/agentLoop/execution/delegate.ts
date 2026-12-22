import type { LobeChatDatabase } from '@/database/type';

import { records } from '../execution';

type Entry = { sourceSeq: number; eventKey: string; digest: string };
type Receipt = { key: string; seq: number; digest: string };

export async function readDelegated(db: LobeChatDatabase, turnId: string, items: Entry[]) {
  return (
    await records(db, turnId).list<Receipt>(
      'delegate',
      items.map((item) => item.eventKey),
    )
  ).map((r) => r.data);
}
export async function acknowledgeBatch(
  db: LobeChatDatabase,
  owner: { id: string },
  items: Entry[],
) {
  const store = records(db, owner.id);
  const prior = new Map((await readDelegated(db, owner.id, items)).map((item) => [item.key, item]));
  const changes = items.flatMap(({ eventKey: key, sourceSeq: seq, digest }) => {
    const existing = prior.get(key);
    if (existing && (existing.seq !== seq || existing.digest !== digest))
      throw new Error('External event identity conflict');
    return existing
      ? []
      : [{ collection: 'delegate' as const, id: key, data: { key, seq, digest } }];
  });
  for (let i = 0; i < changes.length; i += 64) await store.mutate(changes.slice(i, i + 64));
}
