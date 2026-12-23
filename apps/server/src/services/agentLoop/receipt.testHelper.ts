import { create } from '@bufbuild/protobuf';
import { expect } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type InvokeToolRequest,
  type Receipt,
  RecordReceiptRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { drainAdapterReceipts, receive } from './actions';
import { asAction } from './actionState';
import { connection } from './execution';
import { readTool } from './execution/toolRequests';
import { runtimeFixture } from './runtime.testHelper';
import { sha256 } from './state';

// Mirror Go's append -> RecordReceipt ordering, including a post-execution
// stream loss where the scheduled repair has to deliver the same effect.
export async function acceptWorkerReceipt(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  request: InvokeToolRequest,
  receipt: Receipt,
  disconnected = false,
) {
  const { turnId, actionId, epoch, grant } = request;
  const stored = (await readTool(db, turnId, actionId))!;
  expect(stored.receipt).toBeFalsy();
  const commandId = 'receipt-' + sha256(receipt.dispatchId);
  if (disconnected) {
    for (const item of runtimeFixture.scheduled.values())
      if (item.turnId === turnId && item.queue === 'recovery') item.dueAtMs = 0n;
    await drainAdapterReceipts(db, deployment);
  } else {
    const action = asAction(stored);
    action.version++;
    action.receipt = receipt;
    action.status = receipt.status;
    await connection(db).dispatch.append({
      turnId,
      epoch,
      command: create(CommandSchema, { action, kind: 'receipt', commandId }),
    });
  }
  expect((await readTool(db, turnId, actionId))!.receipt).toBeFalsy();
  const input = create(RecordReceiptRequestSchema, { turnId, actionId, epoch, grant, receipt });
  const saved = await receive(db, deployment, input);
  expect(saved.duplicate).toBe(false);
  const repeated = await receive(db, deployment, input);
  expect(repeated.content).toBe(saved.content);
  expect(repeated).toMatchObject({
    duplicate: true,
    version: saved.version,
    acceptedSeq: saved.acceptedSeq,
  });
  return saved;
}
