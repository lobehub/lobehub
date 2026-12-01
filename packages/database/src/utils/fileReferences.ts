import type { SQL } from 'drizzle-orm';
import { and, eq, notExists } from 'drizzle-orm';

import {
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

/**
 * Whether no persisted content references a `files` row: no message or channel
 * message attachment, session file, document (soft-deleted ones included),
 * knowledge base, agent knowledge file, generation, TTS clip, verification
 * evidence or meeting recording. Upload sessions and derived chunks are
 * bookkeeping, not content owners.
 *
 * `documents` narrows which documents count as a reference; omitted, every
 * document pointing at the file keeps it.
 */
export const fileUnreferenced = (
  db: Pick<LobeChatDatabase | Transaction, 'select'>,
  options: { documents?: SQL } = {},
) =>
  and(
    notExists(
      db
        .select({ id: messagesFiles.fileId })
        .from(messagesFiles)
        .where(eq(messagesFiles.fileId, files.id)),
    ),
    notExists(
      db
        .select({ id: channelMessageFiles.fileId })
        .from(channelMessageFiles)
        .where(eq(channelMessageFiles.fileId, files.id)),
    ),
    notExists(
      db
        .select({ id: filesToSessions.fileId })
        .from(filesToSessions)
        .where(eq(filesToSessions.fileId, files.id)),
    ),
    notExists(
      db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.fileId, files.id), options.documents)),
    ),
    notExists(
      db
        .select({ id: knowledgeBaseFiles.fileId })
        .from(knowledgeBaseFiles)
        .where(eq(knowledgeBaseFiles.fileId, files.id)),
    ),
    notExists(
      db
        .select({ id: agentsFiles.fileId })
        .from(agentsFiles)
        .where(eq(agentsFiles.fileId, files.id)),
    ),
    notExists(
      db
        .select({ id: generations.fileId })
        .from(generations)
        .where(eq(generations.fileId, files.id)),
    ),
    notExists(
      db.select({ id: messageTTS.fileId }).from(messageTTS).where(eq(messageTTS.fileId, files.id)),
    ),
    notExists(
      db
        .select({ id: verifyEvidence.fileId })
        .from(verifyEvidence)
        .where(eq(verifyEvidence.fileId, files.id)),
    ),
    notExists(
      db
        .select({ id: meetings.audioFileId })
        .from(meetings)
        .where(eq(meetings.audioFileId, files.id)),
    ),
  );
