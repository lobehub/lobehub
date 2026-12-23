import { and, asc, gte, isNotNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { readableOperations } from './authority';
import { snapshotKey } from './operation';
import { readObject, type RecordingObjects } from './storage';

const operationId = z.string().regex(/^op_go_[\da-f]{32}$/);
const limit = z.number().int().min(1).max(256);

export const completedInput = z.strictObject({
  /** The `next` of the previous page of the same hour. */
  after: operationId.optional(),
  /** When the traces were written, in UTC. */
  hour: z.string().regex(/^\d{4}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])$/),
  limit,
});
export const backfillInput = z.strictObject({
  after: z.strictObject({ at: z.iso.datetime({ precision: 6 }), id: operationId }).optional(),
  /** When the operations were created. */
  from: z.iso.datetime(),
  limit,
  to: z.iso.datetime(),
});

const entrySchema = z.object({
  completedAt: z.iso.datetime(),
  operationId,
  revision: z.number().int().positive(),
  snapshotKey: z.string().min(1).max(1024),
});

/**
 * The traces Go finished in one hour, by operation ID. An hour that is not over
 * can still get IDs before the last one read, so callers read recent hours again.
 */
export async function completedTraces(
  db: LobeChatDatabase,
  objects: RecordingObjects,
  deploymentId: string,
  { after, hour, limit }: z.infer<typeof completedInput>,
) {
  const prefix = `agent-traces/v1/index/${hour}/`;
  const keys = await objects.listFileKeys(prefix, limit, after && `${prefix}${after}.json`);
  const entries: z.infer<typeof entrySchema>[] = [];
  for (let i = 0; i < keys.length; i += 16) {
    const read = await Promise.all(
      keys.slice(i, i + 16).map(async (key) => {
        const bytes = await readObject(objects, key, 16 * 1024);
        // Cleaned up since it was listed.
        if (!bytes) return;
        const entry = entrySchema.parse(JSON.parse(Buffer.from(bytes).toString('utf8')));
        if (key !== `${prefix}${entry.operationId}.json`)
          throw new Error('A trace index entry names another operation');
        return entry;
      }),
    );
    entries.push(...read.filter((entry) => entry !== undefined));
  }
  const readable = await readableOperations(
    db,
    entries.map((entry) => entry.operationId),
    deploymentId,
  );
  const items = entries.flatMap(({ completedAt, operationId: id, revision, snapshotKey: key }) => {
    const row = readable.get(id);
    // Another deployment may share the bucket, and a source may be gone by now.
    return row && snapshotKey(row) === key ? [{ completedAt, id, key, revision }] : [];
  });
  return {
    items,
    next: keys.length === limit ? keys.at(-1)!.slice(prefix.length, -'.json'.length) : undefined,
    withheld: entries.length - items.length,
  };
}

/**
 * Finished traces by when their operation was created, for hours whose index was
 * cleaned up before it was read. Slow, and Go may still be writing the last ones.
 */
export async function finishedTraces(
  db: LobeChatDatabase,
  deploymentId: string,
  { after, from, limit, to }: z.infer<typeof backfillInput>,
) {
  // A JavaScript date would lose the microseconds and with them some rows.
  const at = sql<string>`to_char(${op.createdAt} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const rows = await db
    .select({ at, id: op.id })
    .from(op)
    .where(
      and(
        sql`left(${op.id}, 6) = 'op_go_'`,
        isNotNull(op.completedAt),
        isNotNull(op.traceS3Key),
        gte(op.createdAt, new Date(from)),
        lt(op.createdAt, new Date(to)),
        after && sql`(${op.createdAt}, ${op.id}) > (${after.at}::timestamptz, ${after.id})`,
      ),
    )
    .orderBy(asc(op.createdAt), asc(op.id))
    .limit(limit);
  const readable = await readableOperations(
    db,
    rows.map(({ id }) => id),
    deploymentId,
  );
  const items = rows.flatMap(({ id }) => {
    const row = readable.get(id);
    const key = row && snapshotKey(row);
    return key ? [{ completedAt: row.completedAt!.toISOString(), id, key }] : [];
  });
  return {
    items,
    next: rows.length === limit ? rows.at(-1) : undefined,
    withheld: rows.length - items.length,
  };
}
