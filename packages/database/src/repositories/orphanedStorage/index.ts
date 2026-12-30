import { AI_GENERATED_FILE_SOURCES, FileSource } from '@lobechat/types';
import type { SQL } from 'drizzle-orm';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  lt,
  notExists,
  notLike,
  or,
  sql,
  sum,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { FileItem } from '../../schemas';
import {
  agentDocuments,
  agentShares,
  documents,
  documentShares,
  expertiseDomains,
  files,
  fileShares,
  generations,
  meetingMinutes,
  taskDocuments,
  topicDocuments,
  verifyCriteria,
  verifyEvidence,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { fileUnreferenced } from '../../utils/fileReferences';
import { notAgentShareFile } from '../../utils/fileVisibility';
import { notTrashed } from '../../utils/softDelete';
import { buildWorkspaceWhere } from '../../utils/workspace';
import { FileDeletionRepository } from '../fileDeletion';
import {
  fileNotShownByToolCallOrWork,
  findFileIdsShownByToolCallOrWork,
} from '../fileDeletion/toolResultImages';

/**
 * Kinds of `files` rows the leaks fixed for #23571 left behind: rows nothing
 * the user can open shows or deletes any more, still counted toward storage.
 *
 * - `generation`: generated media whose generation went with its batch or topic.
 * - `agentDocument`: an agent-document upload whose document, or the document's
 *   every agent binding, is gone. A binding in the agent-document bin still
 *   counts: the retention sweep owns those.
 * - `agentShare`: an upload a visitor made through a share that no longer
 *   exists (the share goes with its agent).
 * - `toolResult`: an image a tool returned whose messages are gone.
 * - `meeting`: a recording uploaded for a meeting but never attached, or one
 *   whose replacement or meeting delete failed to reclaim it (both are best
 *   effort). Meeting audio never shows in the library.
 */
export const ORPHAN_CATEGORIES = [
  'generation',
  'agentDocument',
  'agentShare',
  'toolResult',
  'meeting',
] as const;
export type OrphanCategory = (typeof ORPHAN_CATEGORIES)[number];

/** `orphan` rows are deleted; `ambiguous` ones are left alone and only counted. */
export type OrphanStatus = 'ambiguous' | 'orphan';

export interface OrphanScanOptions {
  /** Only rows created before this instant, so an upload still being attached is never taken. */
  createdBefore: Date;
  /**
   * Leave the tool-call / Work check out of the SQL predicate; the caller runs
   * the batched {@link findFileIdsShownByToolCallOrWork} instead.
   */
  skipToolCallCheck?: boolean;
  /** Only this uploader's rows. */
  userId?: string;
}

/** One user's rows in one scope: their personal space, or one workspace. */
export interface OrphanOwner {
  userId: string;
  workspaceId?: string;
}

/** An orphan as the user's own "unlinked files" list shows it. */
export interface OwnedOrphanFile {
  category: OrphanCategory;
  createdAt: Date;
  fileType: string;
  id: string;
  name: string;
  size: number;
  url: string;
}

export interface OwnedOrphanSummary {
  bytes: number;
  category: OrphanCategory;
  files: number;
}

/**
 * Most rows read per category for one owner's list. Accounts beyond it are
 * leak victims at a scale an operator cleans up; the list says it is partial.
 */
export const OWNED_ORPHAN_SCAN_LIMIT = 1000;

export interface OrphanTally {
  bytes: number;
  category: OrphanCategory;
  files: number;
  status: OrphanStatus;
  userId: string;
}

export interface OrphanCandidate {
  id: string;
  size: number;
  userId: string;
  workspaceId: string | null;
}

const AGENT_DOCUMENT_SOURCE_PATTERN = 'agent-document://%';

/**
 * A document that still owns its upload: bound to an agent (bindings in the
 * bin included), or not an agent document at all.
 */
const liveDocument = (db: LobeChatDatabase) =>
  or(
    exists(
      db
        .select({ id: agentDocuments.id })
        .from(agentDocuments)
        .where(eq(agentDocuments.documentId, documents.id)),
    ),
    notLike(documents.source, AGENT_DOCUMENT_SOURCE_PATTERN),
  );

/**
 * An unbound agent document pointing at the file that something else still
 * points at (a topic, task, share, meeting, verification, expertise domain, or
 * a child document or file). Deleting the upload would change what those show,
 * so the file is left for a person to judge.
 */
const strandedDocumentStillReferenced = (db: LobeChatDatabase) => {
  const childDocuments = alias(documents, 'child_documents');
  const childFiles = alias(files, 'child_files');
  const references = [
    db
      .select({ id: topicDocuments.documentId })
      .from(topicDocuments)
      .where(eq(topicDocuments.documentId, documents.id)),
    db
      .select({ id: taskDocuments.documentId })
      .from(taskDocuments)
      .where(eq(taskDocuments.documentId, documents.id)),
    db
      .select({ id: documentShares.documentId })
      .from(documentShares)
      .where(eq(documentShares.documentId, documents.id)),
    db
      .select({ id: meetingMinutes.documentId })
      .from(meetingMinutes)
      .where(eq(meetingMinutes.documentId, documents.id)),
    db
      .select({ id: verifyCriteria.documentId })
      .from(verifyCriteria)
      .where(eq(verifyCriteria.documentId, documents.id)),
    db
      .select({ id: verifyEvidence.documentId })
      .from(verifyEvidence)
      .where(eq(verifyEvidence.documentId, documents.id)),
    db
      .select({ id: expertiseDomains.id })
      .from(expertiseDomains)
      .where(
        or(
          eq(expertiseDomains.canonDocumentId, documents.id),
          eq(expertiseDomains.lessonBaseDocumentId, documents.id),
        ),
      ),
    db
      .select({ id: childDocuments.id })
      .from(childDocuments)
      .where(eq(childDocuments.parentId, documents.id)),
    db.select({ id: childFiles.id }).from(childFiles).where(eq(childFiles.parentId, documents.id)),
  ];

  return exists(
    db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.fileId, files.id),
          or(...references.map((reference) => exists(reference))),
        ),
      ),
  );
};

const missingShare = (db: LobeChatDatabase) =>
  notExists(
    db
      .select({ id: agentShares.id })
      .from(agentShares)
      .where(sql`${agentShares.id}::text = ${files.metadata} -> 'agentShare' ->> 'shareId'`),
  );

interface CategoryRule {
  /** Among unreferenced candidates, the ones a person has to judge. */
  ambiguous?: (db: LobeChatDatabase) => SQL;
  /** Rows of this kind, before any reference check. */
  candidate: (db: LobeChatDatabase) => SQL | undefined;
  /** Which documents pointing at the file count as a reference; omitted, all do. */
  documents?: (db: LobeChatDatabase) => SQL | undefined;
}

const CATEGORY_RULES: Record<OrphanCategory, CategoryRule> = {
  agentDocument: {
    ambiguous: strandedDocumentStillReferenced,
    candidate: () =>
      and(eq(files.source, FileSource.AgentDocument), notAgentShareFile(files.metadata)),
    documents: liveDocument,
  },
  agentShare: {
    // Provenance without a share id names no share to check.
    ambiguous: () => sql`COALESCE(${files.metadata} -> 'agentShare' ->> 'shareId', '') = ''`,
    candidate: (db) => and(sql`${files.metadata} ? 'agentShare'`, missingShare(db)),
  },
  generation: {
    // A layer of a layer decomposition has its own row, named only from the
    // generation's `asset.layers[].fileId`; it stays while that generation does.
    candidate: (db) =>
      and(
        inArray(files.source, AI_GENERATED_FILE_SOURCES),
        notAgentShareFile(files.metadata),
        notExists(
          db
            .select({ id: generations.id })
            .from(generations)
            .where(sql`${generations.id} = ${files.metadata} ->> 'generationId'`),
        ),
      ),
  },
  meeting: {
    candidate: () => and(eq(files.source, FileSource.Meeting), notAgentShareFile(files.metadata)),
  },
  toolResult: {
    candidate: () =>
      and(eq(files.source, FileSource.ToolResult), notAgentShareFile(files.metadata)),
  },
};

/**
 * Finds and deletes `files` rows the storage leaks of #23571 orphaned, for a
 * one-off hand-run cleanup (`scripts/cleanupOrphanedStorage`). It reads across
 * every owner, then deletes each owner's rows through {@link FileDeletionRepository}
 * under a row lock, re-checking every reference, so the deletion and its
 * `global_files` dedupe are exactly the ones `FileModel.deleteMany` performs.
 *
 * A row is an orphan when it is its category's kind, older than the cutoff,
 * not in the recycle bin, and nothing references it: no attachment, document,
 * knowledge base, agent file, generation, TTS clip, evidence, meeting, tool
 * call, Work version or file share link.
 */
export class OrphanedStorageRepository {
  constructor(private readonly db: LobeChatDatabase) {}

  /** The rows of `category` in `status`, as a `files` predicate. */
  where = (
    category: OrphanCategory,
    status: OrphanStatus,
    options: OrphanScanOptions & { owner?: OrphanOwner },
  ) => {
    const rule = CATEGORY_RULES[category];
    const ambiguous = rule.ambiguous?.(this.db);
    if (status === 'ambiguous' && !ambiguous) return;

    return and(
      rule.candidate(this.db),
      lt(files.createdAt, options.createdBefore),
      notTrashed(files.isDeleted),
      options.userId ? eq(files.userId, options.userId) : undefined,
      options.owner
        ? and(eq(files.userId, options.owner.userId), buildWorkspaceWhere(options.owner, files))
        : undefined,
      // A file its user saved to the Drive is theirs, whatever its source says.
      sql`${files.refType} IS DISTINCT FROM 'library'`,
      fileUnreferenced(this.db, { documents: rule.documents?.(this.db) }),
      options.skipToolCallCheck ? undefined : fileNotShownByToolCallOrWork(this.db),
      notExists(
        this.db
          .select({ id: fileShares.id })
          .from(fileShares)
          .where(eq(fileShares.fileId, files.id)),
      ),
      ambiguous && (status === 'ambiguous' ? ambiguous : sql`NOT (${ambiguous})`),
    );
  };

  /** Files and bytes per category, status and uploader. Reads only. */
  tally = async (options: OrphanScanOptions): Promise<OrphanTally[]> => {
    const tallies: OrphanTally[] = [];
    for (const category of ORPHAN_CATEGORIES) {
      for (const status of ['orphan', 'ambiguous'] as const) {
        const where = this.where(category, status, options);
        if (!where) continue;

        const rows = await this.db
          .select({ bytes: sum(files.size), files: count(), userId: files.userId })
          .from(files)
          .where(where)
          .groupBy(files.userId);
        for (const row of rows) {
          tallies.push({
            bytes: Number(row.bytes ?? 0),
            category,
            files: row.files,
            status,
            userId: row.userId,
          });
        }
      }
    }
    return tallies;
  };

  /** The next `limit` orphans of `category` after `afterId`, in id order. Reads only. */
  findOrphans = (
    category: OrphanCategory,
    options: OrphanScanOptions & { afterId?: string; limit: number },
  ): Promise<OrphanCandidate[]> =>
    this.db
      .select({
        id: files.id,
        size: files.size,
        userId: files.userId,
        workspaceId: files.workspaceId,
      })
      .from(files)
      .where(
        and(
          this.where(category, 'orphan', options),
          options.afterId ? gt(files.id, options.afterId) : undefined,
        ),
      )
      .orderBy(asc(files.id))
      .limit(options.limit);

  /**
   * Delete `candidates` that are still orphans, one transaction per owner.
   *
   * Returns:
   * - `deleted`: the rows removed.
   * - `released`: rows whose stored objects the caller removes after this
   *   resolves; no remaining `files` row or custom emoji uses them.
   */
  deleteOrphans = async (
    category: OrphanCategory,
    candidates: OrphanCandidate[],
    options: OrphanScanOptions & { removeGlobalFile: boolean },
  ): Promise<{ deleted: FileItem[]; released: FileItem[] }> => {
    const owners = new Map<string, { ids: string[]; userId: string; workspaceId?: string }>();
    for (const candidate of candidates) {
      const key = `${candidate.workspaceId ?? ''}\u0000${candidate.userId}`;
      const owner = owners.get(key) ?? {
        ids: [],
        userId: candidate.userId,
        workspaceId: candidate.workspaceId ?? undefined,
      };
      owner.ids.push(candidate.id);
      owners.set(key, owner);
    }

    const deleted: FileItem[] = [];
    const released: FileItem[] = [];
    const condition = this.where(category, 'orphan', options);
    for (const owner of owners.values()) {
      const result = await new FileDeletionRepository(
        this.db,
        owner.userId,
        owner.workspaceId,
      ).deleteStillMatching(owner.ids, condition, options.removeGlobalFile);
      deleted.push(...result.deleted);
      released.push(...result.released);
    }
    return { deleted, released };
  };

  /**
   * One user's own orphans in one scope, for the drive's "unlinked files" view:
   * at most {@link OWNED_ORPHAN_SCAN_LIMIT} per category, largest first.
   * Ambiguous rows are never listed: deleting them would change what something
   * else shows, so they stay with the operator script. Reads only.
   */
  listOwned = async (
    owner: OrphanOwner,
    options: { createdBefore: Date },
  ): Promise<{ items: OwnedOrphanFile[]; summary: OwnedOrphanSummary[]; truncated: boolean }> => {
    const candidates: { category: OrphanCategory; rows: Omit<OwnedOrphanFile, 'category'>[] }[] =
      [];
    let truncated = false;

    for (const category of ORPHAN_CATEGORIES) {
      const rows = await this.db
        .select({
          createdAt: files.createdAt,
          fileType: files.fileType,
          id: files.id,
          name: files.name,
          size: files.size,
          url: files.url,
        })
        .from(files)
        .where(
          this.where(category, 'orphan', {
            createdBefore: options.createdBefore,
            owner,
            skipToolCallCheck: true,
          }),
        )
        .orderBy(desc(files.size), asc(files.id))
        .limit(OWNED_ORPHAN_SCAN_LIMIT);
      if (rows.length === OWNED_ORPHAN_SCAN_LIMIT) truncated = true;
      if (rows.length > 0) candidates.push({ category, rows });
    }

    // Reads every tool call of the owner, so it runs once for all categories.
    const shown = await findFileIdsShownByToolCallOrWork(
      this.db,
      owner,
      candidates.flatMap(({ rows }) => rows.map((row) => row.id)),
    );

    const items: OwnedOrphanFile[] = [];
    const summary: OwnedOrphanSummary[] = [];
    const seen = new Set<string>();
    for (const { category, rows } of candidates) {
      // Categories can overlap (a generated file carried into a share); list each file once.
      const orphans = rows.filter((row) => !shown.has(row.id) && !seen.has(row.id));
      if (orphans.length === 0) continue;

      for (const row of orphans) {
        seen.add(row.id);
        items.push({ ...row, category });
      }
      summary.push({
        bytes: orphans.reduce((total, row) => total + row.size, 0),
        category,
        files: orphans.length,
      });
    }

    return { items, summary, truncated };
  };

  /**
   * Delete the given rows of one owner that are still orphans, re-checked
   * under a row lock with the same rules {@link listOwned} applies, so a file
   * referenced since the list was read is kept.
   *
   * Returns:
   * - `deleted`: the rows removed.
   * - `released`: rows whose stored objects the caller removes after this resolves.
   */
  deleteOwned = async (
    owner: OrphanOwner,
    ids: string[],
    options: { createdBefore: Date; removeGlobalFile: boolean },
  ): Promise<{ deleted: FileItem[]; released: FileItem[] }> => {
    const deleted: FileItem[] = [];
    const released: FileItem[] = [];
    let remaining = [...new Set(ids)];
    const repository = new FileDeletionRepository(this.db, owner.userId, owner.workspaceId);

    for (const category of ORPHAN_CATEGORIES) {
      if (remaining.length === 0) break;

      const result = await repository.deleteStillMatching(
        remaining,
        this.where(category, 'orphan', {
          createdBefore: options.createdBefore,
          owner,
          skipToolCallCheck: true,
        }),
        options.removeGlobalFile,
        {
          exclude: (trx, rows) =>
            findFileIdsShownByToolCallOrWork(
              trx,
              owner,
              rows.map((row) => row.id),
            ),
        },
      );
      deleted.push(...result.deleted);
      released.push(...result.released);

      const removed = new Set(result.deleted.map((file) => file.id));
      remaining = remaining.filter((id) => !removed.has(id));
    }

    return { deleted, released };
  };
}
