import { TRPCError } from '@trpc/server';

import { readLatest } from './latest';
import { isRecorded, snapshotKey, type TracedOperation, traceRoot } from './operation';
import { notRecorded, notStored, processing } from './read';
import { loopTraceStores, type SignedObjects, type TraceStores } from './storage';

/**
 * How long a link works. It can outlive a permission change. A download that
 * began before may take longer.
 */
const expiresIn = 60;

/** Clients that download traces do not ask again, so wait a little for them. */
const patience = { everyMs: 500, forMs: 10_000 };

/**
 * A link to the whole trace, in the format of the previous engine. While a turn
 * goes on there is no such file, so `prepare` asks Go to write one. The caller
 * has checked who may read it.
 *
 * @param prepare resolves to whether Go still knows the turn.
 */
export async function traceDownload(
  operation: TracedOperation,
  prepare: () => Promise<boolean>,
  stores: TraceStores = loopTraceStores(),
  { everyMs, forMs } = patience,
) {
  if (!isRecorded(operation)) throw notRecorded();
  const { recordings, snapshots } = stores;
  const root = traceRoot(operation);
  const sign = async (objects: SignedObjects, key: string) => ({
    key,
    url: await objects.createPreSignedUrlForPreview(key, expiresIn),
  });
  const latest = recordings && (await readLatest(recordings, root));

  const finished = (key: string) => {
    // The operation may have been read before it ended, so its own key can be unset.
    if (!snapshotKey({ id: operation.id, traceS3Key: key }))
      throw new Error('A trace names a finished file of another turn');
    return sign(snapshots, key);
  };
  if (latest?.snapshot) return finished(latest.snapshot.key);

  if (operation.completedAt) {
    if (latest) throw processing();
    // The recording was cleaned up, or never was in a bucket this server knows.
    const key = snapshotKey(operation)!;
    if (!(await snapshots.exists(key))) throw notStored();
    return sign(snapshots, key);
  }

  if (!recordings)
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'The trace can be downloaded after the operation has ended.',
    });

  // Newer steps keep arriving. A file that has those of now is good enough.
  const wanted = latest?.revision ?? 1;
  const stageOf = (one: typeof latest) =>
    one?.stage && one.stage.revision >= wanted ? sign(recordings, one.stage.key) : undefined;
  const ready = stageOf(latest);
  if (ready) return ready;

  if (!(await prepare())) throw processing();
  for (let waited = 0; waited < forMs; waited += everyMs) {
    await new Promise((resolve) => {
      setTimeout(resolve, everyMs);
    });
    const now = await readLatest(recordings, root);
    if (now?.snapshot) return finished(now.snapshot.key);
    const stage = stageOf(now);
    if (stage) return stage;
  }
  throw processing();
}
