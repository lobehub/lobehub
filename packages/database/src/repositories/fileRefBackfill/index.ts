import type { FileRefType } from '@lobechat/types';
import { refTypeOfSource } from '@lobechat/types';
import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';

import {
  acceptanceReviewMarks,
  agentsFiles,
  channelMessageFiles,
  channelMessages,
  documents,
  files,
  filesToSessions,
  generations,
  knowledgeBaseFiles,
  meetings,
  messages,
  messagesFiles,
  messageTTS,
  verifyEvidence,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';

/** A file without a ref type, as the backfill sees it. */
export interface BackfillFile {
  createdAt: Date;
  id: string;
  parentId: string | null;
  source: string | null;
}

/** One place that references a file, read as the ref it would make: when, and which object. */
export interface RefCandidate {
  /** When the reference was made; `null` where the table keeps no time. */
  at: Date | null;
  id: string | null;
  type: FileRefType;
}

export interface BackfilledRef {
  id: string;
  refId: string | null;
  refType: FileRefType;
}

/**
 * How soon after an upload a message must carry the file for it to count as the
 * message's attachment. Old chat attachments and old Drive uploads both have no
 * `source`; a Drive file someone attaches to a chat later stays in the Drive.
 */
export const ATTACHED_ON_UPLOAD_MS = 60 * 60 * 1000;

/**
 * The ref an existing file gets, or `undefined` to leave it unset, which
 * counts as library material. A file's `source` decides when it names what the
 * file was made for; the ref is then its earliest reference of that type.
 * Otherwise the earliest reference decides, and only on firm evidence: generated
 * media, a recording or evidence, or a message that carried the file within
 * {@link ATTACHED_ON_UPLOAD_MS} of its upload. Files in a folder, ever put in a
 * library or on an agent, under a page or referenced only by URL stay unset.
 */
export const decideRef = (
  file: BackfillFile,
  references: RefCandidate[],
): Omit<BackfilledRef, 'id'> | undefined => {
  const at = (reference: RefCandidate) => (reference.at ?? file.createdAt).getTime();
  const byTime = references.toSorted((a, b) => at(a) - at(b));

  const sourceType = refTypeOfSource(file.source);
  if (sourceType) {
    const reference = byTime.find((candidate) => candidate.type === sourceType);
    return { refId: reference?.id ?? null, refType: sourceType };
  }

  // Putting a file in a library or on an agent is a deliberate library action.
  const first = byTime[0];
  if (!first || file.parentId || byTime.some((reference) => reference.type === 'library')) return;

  switch (first.type) {
    case 'generation':
    case 'other': {
      return { refId: first.id, refType: first.type };
    }
    case 'message':
    case 'channel_message': {
      return at(first) - file.createdAt.getTime() <= ATTACHED_ON_UPLOAD_MS
        ? { refId: first.id, refType: first.type }
        : undefined;
    }
    default: {
      return;
    }
  }
};

/**
 * Records refs for files uploaded before refs existed (`files.ref_type`
 * null), from what references them and their `source`. Writes only
 * `ref_type` and `ref_id`, and only while `ref_type` is still null, so a
 * rerun changes nothing and a file uploaded meanwhile keeps the ref it named.
 */
export class FileRefBackfillRepository {
  private db: LobeChatDatabase;

  constructor(db: LobeChatDatabase) {
    this.db = db;
  }

  /** The next files without a ref type after `cursor`, by id. */
  nextBatch = (cursor: string, limit: number): Promise<BackfillFile[]> =>
    this.db
      .select({
        createdAt: files.createdAt,
        id: files.id,
        parentId: files.parentId,
        source: files.source,
      })
      .from(files)
      .where(and(isNull(files.refType), gt(files.id, cursor)))
      .orderBy(asc(files.id))
      .limit(limit);

  /** Refs for a batch; files left unset are not listed. */
  plan = async (batch: BackfillFile[]): Promise<BackfilledRef[]> => {
    const references = await this.references(batch.map((file) => file.id));

    return batch.flatMap((file) => {
      const ref = decideRef(file, references.get(file.id) ?? []);
      return ref ? [{ id: file.id, ...ref }] : [];
    });
  };

  /** Writes the refs of files still without one; returns how many were written. */
  apply = async (refs: BackfilledRef[]): Promise<number> => {
    if (refs.length === 0) return 0;

    const values = sql.join(
      refs.map((ref) => sql`(${ref.id}::text, ${ref.refType}::text, ${ref.refId}::text)`),
      sql`, `,
    );
    const result = await this.db.execute(sql`
      UPDATE files AS f
      SET ref_type = u.ref_type, ref_id = u.ref_id
      FROM (VALUES ${values}) AS u(id, ref_type, ref_id)
      WHERE f.id = u.id AND f.ref_type IS NULL
      RETURNING f.id
    `);
    // node-postgres returns `{ rows }`; other drivers return the rows themselves.
    if (Array.isArray(result)) return result.length;
    return 'rows' in result && Array.isArray(result.rows) ? result.rows.length : 0;
  };

  private references = async (fileIds: string[]) => {
    const byFile = new Map<string, RefCandidate[]>();
    if (fileIds.length === 0) return byFile;

    const owned =
      (type: FileRefType) => (row: { at: Date | null; fileId: string; id: string | null }) => ({
        fileId: row.fileId,
        reference: { at: row.at, id: row.id, type },
      });

    const groups = await Promise.all([
      this.db
        .select({
          at: messages.createdAt,
          fileId: messagesFiles.fileId,
          id: messagesFiles.messageId,
        })
        .from(messagesFiles)
        .innerJoin(messages, eq(messages.id, messagesFiles.messageId))
        .where(inArray(messagesFiles.fileId, fileIds))
        .then((rows) => rows.map(owned('message'))),
      this.db
        .select({
          at: messages.createdAt,
          fileId: sql<string>`${messageTTS.fileId}`,
          id: messageTTS.id,
        })
        .from(messageTTS)
        .innerJoin(messages, eq(messages.id, messageTTS.id))
        .where(inArray(messageTTS.fileId, fileIds))
        .then((rows) => rows.map(owned('message'))),
      this.db
        .select({
          at: channelMessages.createdAt,
          fileId: channelMessageFiles.fileId,
          id: channelMessageFiles.messageId,
        })
        .from(channelMessageFiles)
        .innerJoin(channelMessages, eq(channelMessages.id, channelMessageFiles.messageId))
        .where(inArray(channelMessageFiles.fileId, fileIds))
        .then((rows) => rows.map(owned('channel_message'))),
      this.db
        .select({
          at: generations.createdAt,
          fileId: sql<string>`${generations.fileId}`,
          id: generations.generationBatchId,
        })
        .from(generations)
        .where(inArray(generations.fileId, fileIds))
        .then((rows) => rows.map(owned('generation'))),
      this.db
        .select({
          at: meetings.createdAt,
          fileId: sql<string>`${meetings.audioFileId}`,
          id: meetings.id,
        })
        .from(meetings)
        .where(inArray(meetings.audioFileId, fileIds))
        .then((rows) => rows.map(owned('other'))),
      this.db
        .select({
          at: verifyEvidence.createdAt,
          fileId: sql<string>`${verifyEvidence.fileId}`,
          id: verifyEvidence.id,
        })
        .from(verifyEvidence)
        .where(inArray(verifyEvidence.fileId, fileIds))
        .then((rows) => rows.map(owned('other'))),
      this.db
        .select({
          at: acceptanceReviewMarks.createdAt,
          fileId: sql<string>`${acceptanceReviewMarks.screenshotFileId}`,
          id: acceptanceReviewMarks.id,
        })
        .from(acceptanceReviewMarks)
        .where(inArray(acceptanceReviewMarks.screenshotFileId, fileIds))
        .then((rows) => rows.map(owned('other'))),
      this.db
        .select({
          at: documents.createdAt,
          fileId: sql<string>`${documents.fileId}`,
          id: documents.id,
        })
        .from(documents)
        .where(inArray(documents.fileId, fileIds))
        .then((rows) => rows.map(owned('document'))),
      this.db
        .select({
          at: knowledgeBaseFiles.createdAt,
          fileId: knowledgeBaseFiles.fileId,
          id: sql<null>`NULL`,
        })
        .from(knowledgeBaseFiles)
        .where(inArray(knowledgeBaseFiles.fileId, fileIds))
        .then((rows) => rows.map(owned('library'))),
      this.db
        .select({ at: agentsFiles.createdAt, fileId: agentsFiles.fileId, id: sql<null>`NULL` })
        .from(agentsFiles)
        .where(inArray(agentsFiles.fileId, fileIds))
        .then((rows) => rows.map(owned('library'))),
      this.db
        .select({ at: sql<null>`NULL`, fileId: filesToSessions.fileId, id: sql<null>`NULL` })
        .from(filesToSessions)
        .where(inArray(filesToSessions.fileId, fileIds))
        .then((rows) => rows.map(owned('library'))),
    ]);

    for (const { fileId, reference } of groups.flat()) {
      const list = byFile.get(fileId);
      if (list) list.push(reference);
      else byFile.set(fileId, [reference]);
    }
    return byFile;
  };
}
