import type { LobeChatDatabase } from '@/database/type';

import { records } from '../execution';

export type GrantChange = {
  source: 'tool' | 'material';
  op: 'add' | 'remove' | 'replace';
  key: string;
  version: string;
};
type Authorization = {
  anchor: number;
  revision: string;
  previousRevision?: string;
  policyVersion: string;
  changes: GrantChange[];
};

/** An authorization receipt is immutable. Store the changed grants and
 * hashes only, not a second document, tool catalog or execution plan. */

export async function confirmGrants(db: LobeChatDatabase, turnId: string, delta: Authorization) {
  const store = records(db, turnId);
  const prior = await store.get<Authorization>('grant', delta.revision);
  if (prior) {
    if (JSON.stringify(prior.data) !== JSON.stringify(delta))
      throw new Error('Grant revision conflict');
    return;
  }
  await store.write('grant', delta.revision, delta);
}
