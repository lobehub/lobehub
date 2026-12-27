import { VIDEO_TRANSCRIPT_MIME_TYPES } from '@lobechat/utils/isChunkingUnsupported';
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm';

import { documents, files } from '../schemas';
import type { Transaction } from '../type';

type LockDB = Pick<Transaction, 'select'>;

export const lockVideoTranscript = (tx: LockDB, fileId: string) =>
  lockVideoTranscripts(tx, eq(files.id, fileId));

// Lock only video candidates. Concurrent batches acquire advisory locks in the same order.
// Read the mirrors in a separate statement so a first publication is visible after waiting.
export const lockVideoTranscripts = async (tx: LockDB, condition: SQL, scope?: SQL) => {
  const key = sql`hashtext('parseFile:' || ${files.id})::bigint`;
  const videos = await tx
    .select({ id: files.id, lock: sql`pg_advisory_xact_lock(${key})` })
    .from(files)
    .where(and(condition, scope, inArray(files.fileType, VIDEO_TRANSCRIPT_MIME_TYPES)))
    .orderBy(key);
  if (!videos.length) return;

  // Match document-to-file edits. Lock the mirror before locking the file.
  await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        inArray(
          documents.fileId,
          videos.map(({ id }) => id),
        ),
        eq(documents.sourceType, 'file'),
        sql`${documents.metadata}->>'source' = 'video-transcript'`,
      ),
    )
    .for('update');
};
