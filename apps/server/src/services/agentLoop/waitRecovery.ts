import { create, fromBinary, toBinary } from '@bufbuild/protobuf';

import { readDrafts, saveDrafts } from '@/database/models/agentTurn/drafts';
import { latestWait, releaseWait, type Wait, waitRecord } from '@/database/models/agentTurn/waits';
import { asyncTasks } from '@/database/schemas';
import { type Recovery, RecoverySchema } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  type RecoveryDelta,
  RecoveryDeltaSchema,
  RunRecordSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import { retireLease } from './leaseTransfer';
import { decode, encode, invalid, type LockedTurn, sha256 } from './state';

export async function saveWait(
  turn: LockedTurn,
  receipt: Omit<Wait, 'recovery'>,
  input: Recovery,
  delta: RecoveryDelta,
) {
  const { db, row } = turn;
  await releaseWait(db, row.id, true);
  await saveDrafts(
    db,
    row.id,
    delta.runs.map((run) => ({ attemptId: run.attemptId, wire: encode(RunRecordSchema, run) })),
  );
  // Action and command receipts have independent durable owners. Never use
  // worker-supplied copies on restore, even when the wire digest is valid.
  const recovery = encode(
    RecoverySchema,
    create(RecoverySchema, {
      ...input,
      actions: [],
      commands: [],
      checkpoint: toBinary(
        RecoveryDeltaSchema,
        create(RecoveryDeltaSchema, { ...delta, runs: [] }),
      ),
    }),
  );
  await db
    .with(retireLease(turn))
    .insert(asyncTasks)
    .values(waitRecord(row, { ...receipt, recovery }));
}

export async function restoreWait({ db, row, state }: LockedTurn) {
  const encoded = await latestWait(db, row.id);
  if (!encoded) {
    if (state.parkId) invalid();
    return;
  }
  const saved = decode(RecoverySchema, encoded);
  const delta = fromBinary(RecoveryDeltaSchema, saved.checkpoint);
  const drafts = await readDrafts(db, row.id);
  delta.runs = drafts.map(({ wire }) => decode(RunRecordSchema, wire));
  saved.checkpoint = toBinary(RecoveryDeltaSchema, delta);
  if (
    sha256(saved.checkpoint) !== Buffer.from(saved.digest).toString('hex') ||
    delta.historyRev !== BigInt(state.historyRev)
  )
    invalid();
  return saved;
}
