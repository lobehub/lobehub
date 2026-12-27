import type { SQL } from 'drizzle-orm';
import { and, eq, inArray, notExists, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';

import {
  acceptanceReviewMarks,
  agentsFiles,
  channelMessageFiles,
  documents,
  files,
  filesToSessions,
  generations,
  knowledgeBaseFiles,
  meetings,
  messagesFiles,
  messageTTS,
  verifyEvidence,
} from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';

interface FileReference {
  column: AnyPgColumn;
  table: PgTable;
}

/**
 * Every column through which persisted content keeps a `files` row alive: a
 * message or channel message attachment, session file, document (soft-deleted
 * ones included), knowledge base, agent knowledge file, generation, TTS clip,
 * verification evidence, meeting recording or acceptance review screenshot.
 * Upload sessions and derived chunks are bookkeeping, not content owners.
 *
 * The one list both {@link findReferencedFileIds} and {@link fileUnreferenced}
 * read, so a deletion and a cleanup scan can never disagree about what counts.
 * A new table that stores a file id belongs here.
 */
export const FILE_REFERENCES: FileReference[] = [
  { column: messagesFiles.fileId, table: messagesFiles },
  { column: channelMessageFiles.fileId, table: channelMessageFiles },
  { column: filesToSessions.fileId, table: filesToSessions },
  { column: documents.fileId, table: documents },
  { column: knowledgeBaseFiles.fileId, table: knowledgeBaseFiles },
  { column: agentsFiles.fileId, table: agentsFiles },
  { column: generations.fileId, table: generations },
  { column: messageTTS.fileId, table: messageTTS },
  { column: verifyEvidence.fileId, table: verifyEvidence },
  { column: meetings.audioFileId, table: meetings },
  { column: acceptanceReviewMarks.screenshotFileId, table: acceptanceReviewMarks },
];

/** Content references across all users keep a file alive, even when hidden from the caller. */
export const findReferencedFileIds = async (
  trx: Pick<Transaction, 'select'>,
  ids: string[],
): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();

  const [first, ...rest] = FILE_REFERENCES.map(({ column, table }) =>
    trx
      .select({ id: sql<string>`${column}` })
      .from(table)
      .where(inArray(column, ids)),
  );
  const references = await rest.reduce<typeof first>(
    (query, next) => query.union(next) as unknown as typeof first,
    first,
  );
  return new Set(references.map(({ id }) => id));
};

/**
 * Whether no persisted content references a `files` row (see {@link FILE_REFERENCES}).
 *
 * `documents` narrows which documents count as a reference; omitted, every
 * document pointing at the file keeps it.
 */
export const fileUnreferenced = (
  db: Pick<LobeChatDatabase | Transaction, 'select'>,
  options: { documents?: SQL } = {},
) =>
  and(
    ...FILE_REFERENCES.map(({ column, table }) =>
      notExists(
        db
          .select({ id: sql`1` })
          .from(table)
          .where(and(eq(column, files.id), table === documents ? options.documents : undefined)),
      ),
    ),
  );
