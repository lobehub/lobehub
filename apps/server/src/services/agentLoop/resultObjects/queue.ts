import { randomUUID } from 'node:crypto';

import {
  agentLoopReceipts as receipts,
  agentLoopResultObjects as objects,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { Receipt } from '@/server/modules/AgentLoop/proto/action_pb';

import { maxBytes, type Owner, resultScope } from './codec';

type AcceptedReceipt = Pick<Receipt, 'actionId' | 'dispatchId' | 'receiptId'> & {
  acceptedSeq: number;
  digest: string;
  receipt: string;
};

export function resultThreshold() {
  const configured = process.env.LOOP_RESULT_OBJECT_MIN_BYTES;
  if (!configured || !/^\d+$/.test(configured)) return;
  const size = Number(configured);
  if (Number.isSafeInteger(size) && size <= maxBytes) return size;
}

// Always acknowledge against the original PG bytes. The optional candidate
// is enqueued in the same transaction. No storage I/O or later S3 dependency
// on the live execution path. Zero allows draining without new candidates.
export async function writeReceipt(
  db: LobeChatDatabase,
  owner: Owner,
  deploymentId: string,
  receipt: Receipt,
  data: AcceptedReceipt,
) {
  const threshold = resultThreshold();
  const size = threshold ? Buffer.byteLength(receipt.resultJson) : 0;
  if (owner.sourceDeletedAt || !threshold || size < threshold || size > maxBytes) {
    await db.insert(receipts).values(data);
    return;
  }
  const id = randomUUID();
  await db.insert(receipts).values({ ...data, id });
  await db.insert(objects).values({
    receiptId: id,
    deploymentId,
    size,
    digest: Buffer.from(receipt.resultDigest).toString('hex'),
    scope: resultScope(owner, receipt),
  });
}
