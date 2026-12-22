import type { FileOwnerType } from '@lobechat/types';
import { FileSource } from '@lobechat/types';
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

/** A file without an owner type, as the backfill sees it. */
export interface BackfillFile {
  createdAt: Date;
  id: string;
  parentId: string | null;
  source: string | null;
}

/** One place that references a file, read as the owner it would make: when, and which object. */
export interface OwnerReference {
  /** When the reference was made; `null` where the table keeps no time. */
  at: Date | null;
  id: string | null;
  type: FileOwnerType;
}

export interface BackfilledOwner {
  id: string;
  ownerId: string | null;
  ownerType: FileOwnerType;
}

/**
 * How soon after an upload a message must carry the file for it to count as the
 * message's attachment. Old chat attachments and old Drive uploads both have no
 * `source`; a Drive file someone attaches to a chat later stays in the Drive.
 */
export const ATTACHED_ON_UPLOAD_MS = 60 * 60 * 1000;

/** Sources that name what a file was made for. */
const SOURCE_OWNER_TYPES: Partial<Record<string, FileOwnerType>> = {
  [FileSource.Acceptance]: 'other',
  [FileSource.AgentDocument]: 'document',
  [FileSource.Artboard]: 'other',
  [FileSource.Canvas]: 'other',
  [FileSource.ChatAttachment]: 'message',
  [FileSource.ImageGeneration]: 'generation',
  [FileSource.Meeting]: 'other',
  [FileSource.MusicGeneration]: 'generation',
  [FileSource.PageEditor]: 'document',
  [FileSource.Skill]: 'other',
  [FileSource.ToolResult]: 'message',
  [FileSource.VideoGeneration]: 'generation',
};

/**
 * The owner an existing file gets, or `undefined` to leave it unset, which
 * counts as library material. A file's `source` decides when it names what the
 * file was made for; the owner is then its earliest reference of that type.
 * Otherwise the earliest reference decides, and only on firm evidence: generated
 * media, a recording or evidence, or a message that carried the file within
 * {@link ATTACHED_ON_UPLOAD_MS} of its upload. Files in a folder, ever put in a
 * library or on an agent, under a page or referenced only by URL stay unset.
 */
export const decideOwner = (
  file: BackfillFile,
  references: OwnerReference[],
): Omit<BackfilledOwner, 'id'> | undefined => {
  const at = (reference: OwnerReference) => (reference.at ?? file.createdAt).getTime();
  const byTime = references.toSorted((a, b) => at(a) - at(b));

  const sourceType = file.source ? SOURCE_OWNER_TYPES[file.source] : undefined;
  if (sourceType) {
    const reference = byTime.find((candidate) => candidate.type === sourceType);
    return { ownerId: reference?.id ?? null, ownerType: sourceType };
  }

  // Putting a file in a library or on an agent is a deliberate library action.
  const first = byTime[0];
  if (!first || file.parentId || byTime.some((reference) => reference.type === 'library')) return;

  switch (first.type) {
    case 'generation':
    case 'other': {
      return { ownerId: first.id, ownerType: first.type };
    }
    case 'message':
    case 'channel_message': {
      return at(first) - file.createdAt.getTime() <= ATTACHED_ON_UPLOAD_MS
        ? { ownerId: first.id, ownerType: first.type }
        : undefined;
    }
    default: {
      return;
    }
  }
};

/**
 * Records owners for files uploaded before owners existed (`files.owner_type`
 * null), from what references them and their `source`. Writes only
 * `owner_type` and `owner_id`, and only while `owner_type` is still null, so a
 * rerun changes nothing and a file uploaded meanwhile keeps the owner it named.
 */
export class FileOwnerBackfillRepository {
  private db: LobeChatDatabase;

  constructor(db: LobeChatDatabase) {
    this.db = db;
  }

  /** The next files without an owner type after `cursor`, by id. */
  nextBatch = (cursor: string, limit: number): Promise<BackfillFile[]> =>
    this.db
      .select({
        createdAt: files.createdAt,
        id: files.id,
        parentId: files.parentId,
        source: files.source,
      })
      .from(files)
      .where(and(isNull(files.ownerType), gt(files.id, cursor)))
      .orderBy(asc(files.id))
      .limit(limit);

  /** Owners for a batch; files left unset are not listed. */
  plan = async (batch: BackfillFile[]): Promise<BackfilledOwner[]> => {
    const references = await this.references(batch.map((file) => file.id));

    return batch.flatMap((file) => {
      const owner = decideOwner(file, references.get(file.id) ?? []);
      return owner ? [{ id: file.id, ...owner }] : [];
    });
  };

  /** Writes the owners of files still without one; returns how many were written. */
  apply = async (owners: BackfilledOwner[]): Promise<number> => {
    if (owners.length === 0) return 0;

    const values = sql.join(
      owners.map(
        (owner) => sql`(${owner.id}::text, ${owner.ownerType}::text, ${owner.ownerId}::text)`,
      ),
      sql`, `,
    );
    const result = await this.db.execute(sql`
      UPDATE files AS f
      SET owner_type = u.owner_type, owner_id = u.owner_id
      FROM (VALUES ${values}) AS u(id, owner_type, owner_id)
      WHERE f.id = u.id AND f.owner_type IS NULL
      RETURNING f.id
    `);
    // node-postgres returns `{ rows }`; other drivers return the rows themselves.
    if (Array.isArray(result)) return result.length;
    return 'rows' in result && Array.isArray(result.rows) ? result.rows.length : 0;
  };

  private references = async (fileIds: string[]) => {
    const byFile = new Map<string, OwnerReference[]>();
    if (fileIds.length === 0) return byFile;

    const owned =
      (type: FileOwnerType) => (row: { at: Date | null; fileId: string; id: string | null }) => ({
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
