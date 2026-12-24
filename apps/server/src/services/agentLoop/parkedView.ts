import { Code, ConnectError } from '@connectrpc/connect';
import {
  loopActionSchema,
  loopContextSchema,
  loopViewSnapshotSchema as turnSnapshotSchema,
} from '@lobechat/types';
import { z } from 'zod';

import type { RecoveryDelta } from '@/server/modules/AgentLoop/proto/loop_pb';

import { readWait } from './execution/waits';
import { invalid, type LockedTurn } from './state';

export const loopViewSnapshotSchema = turnSnapshotSchema
  .omit({ model: true, openCalls: true, provider: true })
  .extend({
    context: loopContextSchema.optional(),
    heteroType: z.string().optional(),
    pendingActions: z.array(loopActionSchema),
    successorTurnId: z.string().optional(),
  });
export type LoopViewSnapshot = z.infer<typeof loopViewSnapshotSchema>;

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
  const entry = await readWait(db, row.id);
  if (
    !entry?.active ||
    entry.epoch !== state.epoch ||
    entry.deploymentId !== state.deploymentId ||
    !entry.parkedView
  )
    throw new ConnectError('Wait changed', Code.Aborted);
  const view = entry.parkedView;
  if (base.scope !== 'owner') return { ...base, viewSeq: view.publicSeq };
  return {
    ...base,
    attemptId: view.attemptId ?? base.attemptId,
    context: view.context ?? base.context,
    text: view.text,
    viewSeq: view.viewSeq,
  };
}
