import { and, eq, sql } from 'drizzle-orm';

import { documents } from '../schemas';
import type { Transaction } from '../type';

// Serialize first publication (no document yet) with visibility changes and transfers.
// Existing rows must be locked before files, as in DocumentModel.syncFromFile.
export const lockVideoTranscript = async (tx: Transaction, fileId: string) => {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'parseFile:' + fileId})::bigint)`);
  await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.fileId, fileId),
        eq(documents.sourceType, 'file'),
        sql`${documents.metadata}->>'source' = 'video-transcript'`,
      ),
    )
    .for('update');
};
