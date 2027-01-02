import { z } from 'zod';

import { TraceManifest } from './manifest';
import { readObject, TraceObjectLost, type TraceObjects } from './storage';

const revision = z.number().int().positive();
const seq = z.number().int().nonnegative();
const text = z.string().nullable();
const time = z.iso.datetime();

/** Go adds fields without a new format, so unknown ones are ignored. */
const latestSchema = z.object({
  cause: text,
  coveredSeq: seq,
  /** Null while the turn goes on. */
  expectedSeq: seq.nullable(),
  format: z.literal(1),
  manifestKey: z.string(),
  missingReason: text,
  publishedAt: time,
  receivedSeq: seq,
  revision,
  /** The finished trace, once it is written. */
  snapshot: z.object({ key: z.string(), revision, writtenAt: time }).nullable(),
  /** A download that was prepared while the turn went on. */
  stage: z.object({ key: z.string(), revision }).nullable(),
  state: z.enum(['incomplete', 'ready', 'recording']),
});
export type LatestTrace = z.infer<typeof latestSchema>;

const maxBytes = 64 * 1024;

/**
 * The newest revision of a recording.
 *
 * @returns undefined when there is none: nothing was published yet, or the
 * recording was cleaned up.
 */
export async function readLatest(objects: TraceObjects, root: string) {
  const bytes = await readObject(objects, `${root}latest.json`, maxBytes);
  if (!bytes) return;
  const latest = latestSchema.parse(JSON.parse(Buffer.from(bytes).toString('utf8')));
  if (latest.stage && latest.stage.key !== `${root}snapshot-${latest.stage.revision}.json.zst`)
    throw new Error('A trace names a download of another turn');
  return latest;
}

export function openLatest(
  objects: TraceObjects,
  root: string,
  operationId: string,
  { manifestKey, revision }: LatestTrace,
) {
  const ref =
    manifestKey.startsWith(root) &&
    /^directory-([a-f0-9]{64})\.json\.zst$/.exec(manifestKey.slice(root.length))?.[1];
  if (!ref) throw new TraceObjectLost();
  return TraceManifest.open(objects, root, ref, operationId, revision);
}
