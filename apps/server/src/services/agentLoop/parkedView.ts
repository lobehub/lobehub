import { fromBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { loopContextSchema, type LoopViewSnapshot } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { waits } from '@/database/models/agentTurn/waits';
import { RecoverySchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { type RecoveryDelta, RecoveryDeltaSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { decode, invalid, type LockedTurn, sha256 } from './state';

export function projectedContext(raw?: string) {
  if (!raw || raw.length > 64 * 1024) return;
  try {
    return loopContextSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    return;
  }
}

// The saved delta precedes the worker's final turn.updated(waiting) frame.
// Committing Park consumes that sequence even if the worker loses the ACK.
// Duplicate Park requests read the same row and never advance this cursor.
function waitingSeq(previous: bigint) {
  if (previous >= BigInt(Number.MAX_SAFE_INTEGER)) invalid();
  return Number(previous) + 1;
}

export function parkedView(checkpoint: RecoveryDelta) {
  const last = checkpoint.runs.at(-1);
  return {
    attemptId: last?.attemptId || undefined,
    context: projectedContext(checkpoint.contextJson),
    publicSeq: waitingSeq(checkpoint.publicViewSeq),
    text: last?.response?.content ?? '',
    viewSeq: waitingSeq(checkpoint.viewSeq),
  };
}

/** The owner can recover a draft after the worker has disconnected. A
 * workspace reader selects just the public sequence, never private output.
 * The large recovery record is only needed for pre-projection wait rows. */
export async function readParkedView(
  { db, row, state }: LockedTurn,
  base: LoopViewSnapshot,
): Promise<LoopViewSnapshot> {
  const active = and(
    eq(waits.turnId, row.id),
    eq(waits.deploymentId, state.deploymentId),
    eq(waits.epoch, state.epoch),
    eq(waits.active, true),
  );
  const changed = () => new ConnectError('Wait changed', Code.Aborted);
  if (base.scope !== 'owner') {
    const [entry] = await db
      .select({
        seq: sql<number | null>`(${waits.parkedView}->>'publicSeq')::bigint`.mapWith(Number),
      })
      .from(waits)
      .where(active);
    if (!entry) throw changed();
    return { ...base, viewSeq: entry.seq ?? 0 };
  }
  const [entry] = await db
    .select({
      view: waits.parkedView,
      legacy: sql<
        string | null
      >`CASE WHEN nullif(${waits.parkedView},'null'::jsonb) IS NULL THEN ${waits.recovery} END`,
    })
    .from(waits)
    .where(active);
  if (!entry) throw changed();
  let view = entry.view;
  if (!view && entry.legacy) {
    const recovery = decode(RecoverySchema, entry.legacy);
    if (sha256(recovery.checkpoint) !== Buffer.from(recovery.digest).toString('hex')) invalid();
    const checkpoint = fromBinary(RecoveryDeltaSchema, recovery.checkpoint);
    if (checkpoint.historyRev !== BigInt(state.historyRev)) throw changed();
    view = parkedView(checkpoint);
  }
  if (!view) throw changed();
  return {
    ...base,
    attemptId: view.attemptId ?? base.attemptId,
    context: view.context ?? base.context,
    text: view.text,
    viewSeq: view.viewSeq,
  };
}
