import type { FileAccessScope, FileRef, QueryFileListParams } from '@lobechat/types';
import {
  FileSource,
  FilesTabs,
  getAgentShareFileProvenance,
  LIBRARY_HIDDEN_FILE_SOURCES,
  ordinaryFileAccessScope,
  SortType,
} from '@lobechat/types';
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNull,
  like,
  ne,
  notExists,
  notInArray,
  or,
  sql,
  sum,
} from 'drizzle-orm';

import {
  deleteFileChunks,
  FileDeletionRepository,
  findEmojiReferences,
  findReferencedFileIds,
} from '../repositories/fileDeletion';
import type { FileItem, NewFile, NewGlobalFile } from '../schemas';
import {
  asyncTasks,
  channelMessageFiles,
  documents,
  files,
  filesToSessions,
  globalFiles,
  knowledgeBaseFiles,
  knowledgeBases,
  meetings,
  messages,
  messagesFiles,
  topics,
  users,
} from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import { listStoredBodyDocumentIds, releaseDeletedDocumentBodies } from '../utils/documentBody';
import { resolveMissingFileRecordName } from '../utils/fileRecordName';
import { buildFileTransferUpdate } from '../utils/fileTransfer';
import { buildFileCategoryFilter } from '../utils/fileTypeCategory';
import {
  fileMatchesAccessScope,
  libraryOwnedFile,
  libraryVisibleFile,
  notAgentShareFile,
  ownChatAttachment,
  visitorFileId,
  visitorOwnsFile,
} from '../utils/fileVisibility';
import { lockVideoTranscript, lockVideoTranscripts } from '../utils/lockVideoTranscript';
import type { VisitorFileOwner } from '../utils/visitorFile';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';

/**
 * Minimal file descriptor used to bootstrap user-uploaded files into a sandbox.
 */
export interface SandboxInitFileItem {
  fileType: string;
  id: string;
  name: string;
  size: number;
  /** S3 key / storage url, needs to be turned into a download url before use */
  url: string;
}

export class FileModel {
  private readonly userId: string;
  private db: LobeChatDatabase;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.db = db;
    this.workspaceId = workspaceId;
  }

  private ownership = (callerAgentVisibility?: 'private' | 'public' | null) =>
    buildWorkspaceWhere(
      { callerAgentVisibility, userId: this.userId, workspaceId: this.workspaceId },
      files,
    );

  /**
   * Get file by ID without userId filter (public access)
   * Use this for scenarios like file proxy where file should be accessible by ID alone
   *
   * @param db - Database instance
   * @param id - File ID
   * @returns File record or undefined
   */
  static async getFileById(db: LobeChatDatabase, id: string): Promise<FileItem | undefined> {
    return db.query.files.findFirst({
      where: eq(files.id, id),
    });
  }

  static async getFileForProxy(db: LobeChatDatabase, id: string) {
    const [file] = await db
      .select({ ...getTableColumns(files), visitorFileId: visitorFileId() })
      .from(files)
      .where(eq(files.id, id));
    return file;
  }

  create = async (
    {
      ref,
      ...params
    }: Omit<NewFile, 'id' | 'refId' | 'refType' | 'userId'> & {
      id?: string;
      knowledgeBaseId?: string;
      /**
       * What the file belongs to. Upload paths require it (`FileService`, the
       * `file.createFile` procedure); a row written without one is treated as library.
       */
      ref?: FileRef;
      parentId?: string;
    },
    insertToGlobalFiles?: boolean,
    trx?: Transaction,
  ): Promise<{ id: string }> => {
    // Entry points validate the name; this keeps a writer that still loses it
    // (see `resolveMissingFileRecordName`) from failing the NOT NULL column and
    // dropping the file. Warn with type, source and the call stack only (no
    // url or metadata), so the writer that lost it can be found and fixed.
    const defaultName = resolveMissingFileRecordName(params);
    if (defaultName) {
      console.warn(
        '[FileModel.create] file record had no name; defaulted it (source=%s, fileType=%s, knowledgeBase=%s)\n%s',
        params.source ?? 'none',
        params.fileType,
        params.knowledgeBaseId ? 'yes' : 'no',
        new Error('file record without a name').stack,
      );
      params = { ...params, name: defaultName };
    }

    const executeInTransaction = async (tx: Transaction): Promise<FileItem> => {
      if (insertToGlobalFiles) {
        await tx
          .insert(globalFiles)
          .values({
            creator: this.userId,
            fileType: params.fileType,
            hashId: params.fileHash!,
            metadata: params.metadata,
            size: params.size,
            url: params.url,
          })
          .onConflictDoNothing();
      }

      const result = (await tx
        .insert(files)
        .values(
          buildWorkspacePayload(
            { userId: this.userId, workspaceId: this.workspaceId },
            {
              ...params,
              metadata:
                ref?.kind || ref?.defaulted
                  ? {
                      ...(params.metadata as Record<string, unknown> | undefined),
                      ...(ref.kind && { refKind: ref.kind }),
                      ...(ref.defaulted && { refDefaulted: true }),
                    }
                  : params.metadata,
              refId: ref?.id ?? null,
              refType: ref?.type ?? null,
            },
          ),
        )
        .returning()) as FileItem[];

      const item = result[0]!;

      if (params.knowledgeBaseId) {
        await tx.insert(knowledgeBaseFiles).values(
          buildWorkspacePayload(
            { userId: this.userId, workspaceId: this.workspaceId },
            {
              fileId: item.id,
              knowledgeBaseId: params.knowledgeBaseId,
            },
          ),
        );
      }

      return item;
    };

    const result = await (trx
      ? executeInTransaction(trx)
      : this.db.transaction(executeInTransaction));
    return { id: result.id };
  };

  /**
   * 存到云盘: makes attachments the caller uploaded library material, so they
   * list in the Drive. Only the uploader can move a file; another member's
   * attachment stays theirs.
   *
   * A source that hides a file from the library also ties it to its former
   * ref's cleanup (an agent document's upload, a tool result), so it is
   * cleared; a generated file keeps its source and is protected by its ref
   * type instead. Files of a system object (`other`: artboards, canvases,
   * recordings, skills…) stay with it: that object finds them by source.
   *
   * @returns the ids that moved
   */
  moveToLibrary = async (fileIds: string[]): Promise<string[]> => {
    if (fileIds.length === 0) return [];

    const rows = await this.db
      .update(files)
      .set({
        refId: null,
        refType: 'library',
        source: sql`CASE WHEN ${inArray(files.source, LIBRARY_HIDDEN_FILE_SOURCES)} THEN NULL ELSE ${files.source} END`,
      })
      .where(
        and(
          this.ownership(),
          inArray(files.id, fileIds),
          eq(files.userId, this.userId),
          notInArray(files.refType, ['library', 'other']),
        ),
      )
      .returning({ id: files.id });

    return rows.map((row) => row.id);
  };

  createGlobalFile = async (file: Omit<NewGlobalFile, 'id' | 'userId'>) => {
    return this.db
      .insert(globalFiles)
      .values(file)
      .onConflictDoUpdate({
        target: globalFiles.hashId,
        set: { metadata: file.metadata, url: file.url },
        setWhere: ne(globalFiles.url, file.url),
      })
      .returning();
  };

  updateGlobalFile = async (
    hashId: string,
    data: Partial<Pick<NewGlobalFile, 'metadata' | 'url'>>,
    trx?: Transaction,
  ) => {
    return (trx ?? this.db).update(globalFiles).set(data).where(eq(globalFiles.hashId, hashId));
  };

  /**
   * Pass `trx` when calling inside a transaction: reading through `this.db` would check out a
   * second pool connection while the transaction still holds its locks.
   */
  checkHash = async (hash: string, trx?: Transaction) => {
    const item = await (trx ?? this.db).query.globalFiles.findFirst({
      where: eq(globalFiles.hashId, hash),
    });
    if (!item) return { isExist: false };

    return {
      fileType: item.fileType,
      isExist: true,
      metadata: item.metadata,
      size: item.size,
      url: item.url,
    };
  };

  /**
   * Which of these contents are stored under `keyPrefix`, in one query. It reads
   * the records only, so an object missing from storage goes unnoticed.
   */
  findHashesStoredUnder = async (hashes: string[], keyPrefix: string): Promise<Set<string>> => {
    if (hashes.length === 0) return new Set();
    const rows = await this.db
      .select({ hash: globalFiles.hashId })
      .from(globalFiles)
      .where(and(inArray(globalFiles.hashId, hashes), like(globalFiles.url, `${keyPrefix}%`)));
    return new Set(rows.map((row) => row.hash));
  };

  /**
   * Storage URLs for `hashes` recorded in `global_files`, in one query.
   */
  findUrlsByHashes = async (hashes: string[]): Promise<Map<string, string>> => {
    const unique = [...new Set(hashes)];
    if (unique.length === 0) return new Map();
    const rows = await this.db
      .select({ hash: globalFiles.hashId, url: globalFiles.url })
      .from(globalFiles)
      .where(inArray(globalFiles.hashId, unique));
    return new Map(rows.filter((row) => !!row.url).map((row) => [row.hash, row.url]));
  };

  private deleteInTransaction = async (
    id: string,
    removeGlobalFile: boolean,
    tx: Transaction,
    accessScope: FileAccessScope,
    /** Collects removed mirror documents whose bodies are in object storage. */
    bodyIds: string[] = [],
  ) => {
    // In pglite environment, non-transactional operations cannot be used within a transaction as it will block
    const file = await this.findById(id, { accessScope, transaction: tx });
    if (!file) return;

    const fileHash = file.fileHash;

    // 1. Delete related chunks
    await deleteFileChunks(tx, [id]);

    // 2. Delete mirror documents whose source is this file. Without this,
    // documents.fileId would be set null by FK and leave orphan rows behind
    // (still indexed by BM25, still occupying KB slots).
    const mirrorDocuments = and(
      eq(documents.fileId, id),
      buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, documents),
      eq(documents.sourceType, 'file'),
    );
    bodyIds.push(...(await listStoredBodyDocumentIds(tx, mirrorDocuments)));
    await tx.delete(documents).where(mirrorDocuments);

    // 3. Delete the chunk/embedding asyncTasks tied to this file. files.chunkTaskId
    // and embeddingTaskId are `set null` on the asyncTasks side, so without this
    // the task rows would dangle in the DB forever.
    const taskIds = [file.chunkTaskId, file.embeddingTaskId].filter((taskId): taskId is string =>
      Boolean(taskId),
    );
    if (taskIds.length > 0) {
      await tx.delete(asyncTasks).where(inArray(asyncTasks.id, taskIds));
    }

    // 4. Delete file record
    await tx.delete(files).where(and(eq(files.id, id), this.ownership()));

    if (!fileHash) {
      return removeGlobalFile && getAgentShareFileProvenance(file.metadata) ? file : undefined;
    }

    const result = await tx
      .select({ count: count() })
      .from(files)
      .where(eq(files.fileHash, fileHash));

    const fileCount = result[0].count;

    // delete the file from global file if it is not used by other files
    // if `DISABLE_REMOVE_GLOBAL_FILE` is true, we will not remove the global file
    if (fileCount === 0 && removeGlobalFile && !(await this.hasEmojiReference(tx, [fileHash]))) {
      await tx.delete(globalFiles).where(eq(globalFiles.hashId, fileHash));

      return file;
    }

    return undefined;
  };

  /** Delete a file row within the caller's access scope. */
  delete = async (
    id: string,
    options: {
      accessScope?: FileAccessScope;
      removeGlobalFile?: boolean;
      transaction?: Transaction;
    } = {},
  ) => {
    const { accessScope = ordinaryFileAccessScope, removeGlobalFile = true, transaction } = options;
    const bodyIds: string[] = [];
    const executeInTransaction = async (tx: Transaction) => {
      // Wait for first publication before enumerating the chunks to remove.
      await lockVideoTranscripts(tx, eq(files.id, id), this.ownership());
      return this.deleteInTransaction(id, removeGlobalFile, tx, accessScope, bodyIds);
    };

    // Inside the caller's transaction nothing is committed yet: bodies stay.
    if (transaction) return executeInTransaction(transaction);
    const deleted = await this.db.transaction(executeInTransaction);
    await releaseDeletedDocumentBodies(bodyIds);
    return deleted;
  };

  /**
   * Delete a transient upload only while no persisted content references it.
   * This also covers documents, knowledge bases, agents, channel messages, generated media, TTS
   * and evidence.
   * Locking the file row serializes this cleanup with foreign-key inserts, so a late send either
   * wins ownership and preserves the file or observes the deletion and fails atomically.
   *
   * Resolves to the row only when its stored object should be deleted too;
   * `undefined` covers both "still referenced, kept" and "deleted, object still shared".
   */
  deleteUnreferenced = async (
    id: string,
    options: {
      accessScope?: FileAccessScope;
      removeGlobalFile?: boolean;
      /** Only reclaim this upload source; omitted preserves the general cleanup behavior. */
      source?: FileSource;
    } = {},
  ) => {
    const { accessScope = ordinaryFileAccessScope, removeGlobalFile = true } = options;
    const bodyIds: string[] = [];
    const deleted = await this.db.transaction(async (trx) => {
      await lockVideoTranscripts(trx, eq(files.id, id), this.ownership());
      const [file] = await trx
        .select({ id: files.id })
        .from(files)
        .where(
          and(
            eq(files.id, id),
            this.ownership(),
            options.source ? eq(files.source, options.source) : undefined,
            fileMatchesAccessScope(files.metadata, accessScope),
          ),
        )
        .limit(1)
        .for('update');
      if (!file) return;

      if ((await findReferencedFileIds(trx, [id])).size > 0) return;

      return this.deleteInTransaction(id, removeGlobalFile, trx, accessScope, bodyIds);
    });
    await releaseDeletedDocumentBodies(bodyIds);
    return deleted;
  };

  private hasEmojiReference = async (db: Transaction, hashList: string[]) =>
    (await findEmojiReferences(db, hashList)).length > 0;

  deleteGlobalFile = async (hashId: string) => {
    return this.db.delete(globalFiles).where(eq(globalFiles.hashId, hashId));
  };

  countUsage = async (trx?: Transaction) => {
    const db = trx ?? this.db;
    const result = await db
      .select({
        totalSize: sum(files.size),
      })
      .from(files)
      .where(this.ownership());

    return parseInt(result[0].totalSize!) || 0;
  };

  /**
   * Bytes occupied by one agent share's visitor uploads: this user's rows whose
   * provenance names `shareId`. Backs the share's `maxFileStorage` cap, so it
   * accepts the reservation transaction to be counted inside it.
   */
  countAgentShareUsage = async (shareId: string, trx?: Transaction) => {
    const db = trx ?? this.db;
    const [row] = await db
      .select({ totalSize: sum(files.size) })
      .from(files)
      .where(
        and(this.ownership(), sql`${files.metadata} -> 'agentShare' ->> 'shareId' = ${shareId}`),
      );

    return Number(row?.totalSize ?? 0);
  };

  /**
   * Delete the caller's library files with their chunks, mirror documents and
   * tasks, releasing `global_files` no remaining row uses. The unit of work
   * spans those aggregates, so it lives in {@link FileDeletionRepository}; this
   * forwards to it.
   */
  deleteMany = (...args: Parameters<FileDeletionRepository['deleteMany']>) =>
    new FileDeletionRepository(this.db, this.userId, this.workspaceId).deleteMany(...args);

  clear = async () => {
    return this.db.delete(files).where(this.ownership());
  };

  query = async ({
    category,
    q,
    sortType,
    sorter,
    knowledgeBaseId,
    showFilesInKnowledgeBase,
    callerAgentVisibility,
    excludeKnowledgeBaseIds,
    visibility,
  }: QueryFileListParams & {
    callerAgentVisibility?: 'private' | 'public' | null;
    /**
     * Server-derived list of restricted knowledge bases the caller may not
     * browse. Files linked to these KBs are dropped from cross-KB listings;
     * never populated from client input.
     */
    excludeKnowledgeBaseIds?: string[];
    visibility?: 'private' | 'public';
  } = {}) => {
    // 1. Build where clause
    let whereClause = and(
      q ? ilike(files.name, `%${q}%`) : undefined,
      this.ownership(callerAgentVisibility),
      visibility ? eq(files.visibility, visibility) : undefined,
      knowledgeBaseId ? undefined : libraryOwnedFile(files.refType),
      or(
        libraryVisibleFile(files.source, files.metadata),
        and(
          ownChatAttachment(files.source, files.userId, this.userId),
          notAgentShareFile(files.metadata),
        ),
      ),
    );
    if (category && category !== FilesTabs.All && category !== FilesTabs.Home) {
      const categoryFilter = buildFileCategoryFilter(files.fileType, category as FilesTabs);
      if (categoryFilter === 'none') {
        whereClause = and(whereClause, sql`false`);
      } else if (categoryFilter !== 'all') {
        whereClause = and(whereClause, categoryFilter);
      }
    }

    // 2. Build order clause

    let orderByClause = desc(files.createdAt);
    // create a map for sortable fields
    const sortableFields = {
      createdAt: files.createdAt,
      name: files.name,
      size: files.size,
      updatedAt: files.updatedAt,
    } as const;
    type SortableField = keyof typeof sortableFields;

    if (sorter && sortType && sorter in sortableFields) {
      const sortFunction = sortType.toLowerCase() === SortType.Asc ? asc : desc;
      orderByClause = sortFunction(sortableFields[sorter as SortableField]);
    }

    // 3. Build base query
    let query = this.db
      .select({
        chunkTaskId: files.chunkTaskId,
        createdAt: files.createdAt,
        embeddingTaskId: files.embeddingTaskId,
        fileType: files.fileType,
        id: files.id,
        name: files.name,
        refType: files.refType,
        size: files.size,
        updatedAt: files.updatedAt,
        uploader: {
          avatar: users.avatar,
          fullName: users.fullName,
          id: users.id,
          username: users.username,
        },
        url: files.url,
        userId: files.userId,
        visibility: files.visibility,
      })
      .from(files)
      .leftJoin(users, eq(files.userId, users.id));

    // 4. Add knowledge base query if needed
    if (knowledgeBaseId) {
      // if knowledgeBaseId is provided, it means we are querying files in a knowledge-base

      // @ts-ignore
      query = query.innerJoin(
        knowledgeBaseFiles,
        and(
          eq(files.id, knowledgeBaseFiles.fileId),
          eq(knowledgeBaseFiles.knowledgeBaseId, knowledgeBaseId),
        ),
      );
    }
    // 5. If we don't show files in knowledge base, exclude them
    else if (!showFilesInKnowledgeBase) {
      whereClause = and(
        whereClause,
        notExists(
          this.db.select().from(knowledgeBaseFiles).where(eq(knowledgeBaseFiles.fileId, files.id)),
        ),
      );
    }
    // Cross-KB listing: drop files linked to restricted knowledge bases. A file
    // that also belongs to an open KB is still dropped — over-hiding beats
    // leaking a restricted KB's content through a shared membership.
    else if (excludeKnowledgeBaseIds?.length) {
      whereClause = and(
        whereClause,
        notExists(
          this.db
            .select()
            .from(knowledgeBaseFiles)
            .where(
              and(
                eq(knowledgeBaseFiles.fileId, files.id),
                inArray(knowledgeBaseFiles.knowledgeBaseId, excludeKnowledgeBaseIds),
              ),
            ),
        ),
      );
    }

    // Otherwise, we are just filtering in the global files
    const rows = await query.where(whereClause).orderBy(orderByClause);
    // LEFT JOIN yields a fully-null uploader row when the user record is missing
    // (e.g. deleted account). Collapse those to `null` so the client can rely on
    // `uploader?.id` as the presence check.
    return rows.map((row) => ({
      ...row,
      uploader: row.uploader?.id ? row.uploader : null,
    }));
  };

  findByIds = async (ids: string[], accessScope: FileAccessScope = ordinaryFileAccessScope) => {
    return this.db.query.files.findMany({
      where: and(
        inArray(files.id, ids),
        this.ownership(),
        fileMatchesAccessScope(files.metadata, accessScope),
      ),
    });
  };

  /**
   * Libraries (knowledge bases) a file is filed in that the caller can see. A
   * collaborator may have filed it into their own private library, which the
   * caller must neither learn about nor write to.
   */
  findKnowledgeBaseIds = async (fileId: string): Promise<string[]> => {
    const rows = await this.db
      .select({ id: knowledgeBaseFiles.knowledgeBaseId })
      .from(knowledgeBaseFiles)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeBaseFiles.knowledgeBaseId))
      .where(
        and(
          eq(knowledgeBaseFiles.fileId, fileId),
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            knowledgeBases,
          ),
        ),
      );
    return rows.map((row) => row.id);
  };

  /**
   * Audio owned by a meeting, reached through the meeting rather than the
   * resource library. A member who can read a public meeting may play its
   * recording even though the upload itself stays private to the creator.
   * Only `meeting`-source uploads of that creator qualify, so arbitrary
   * attachments keep their own visibility.
   */
  findMeetingAudio = async (id: string, ownerId: string) => {
    return this.db.query.files.findFirst({
      where: and(
        eq(files.id, id),
        eq(files.userId, ownerId),
        eq(files.source, FileSource.Meeting),
        notAgentShareFile(files.metadata),
      ),
    });
  };

  findById = async (
    id: string,
    options: { accessScope?: FileAccessScope; transaction?: Transaction } = {},
  ) => {
    const { accessScope = ordinaryFileAccessScope, transaction } = options;
    const database = transaction || this.db;
    return database.query.files.findFirst({
      where: and(
        eq(files.id, id),
        this.ownership(),
        fileMatchesAccessScope(files.metadata, accessScope),
      ),
    });
  };

  /**
   * Whether any of the given topics contains a user-owned file attached to a
   * message. This intentionally checks for attachment presence rather than
   * deletability: shared files should still be disclosed in the confirmation
   * UI, while {@link findDeletableFilesByTopicId} remains responsible for
   * preserving references that survive the topic deletion.
   */
  hasFilesByTopicIds = async (topicIds: string[]): Promise<boolean> => {
    if (topicIds.length === 0) return false;

    const [file] = await this.db
      .select({ id: messagesFiles.fileId })
      .from(messagesFiles)
      .innerJoin(messages, eq(messagesFiles.messageId, messages.id))
      .innerJoin(files, eq(messagesFiles.fileId, files.id))
      .where(
        and(
          inArray(messages.topicId, topicIds),
          eq(messagesFiles.userId, this.userId),
          this.ownership(),
        ),
      )
      .limit(1);

    return Boolean(file);
  };

  /**
   * Collect the user-uploaded files that should be pre-loaded into a sandbox for
   * the given topic. Combines two associations and de-duplicates by file id:
   * - files attached to messages inside the topic (`messages_files`)
   * - files attached to the session that owns the topic (`files_to_sessions`)
   * A visitor-funded run can only mount the visitor's attachments on that topic,
   * never the creator's session or the rest of the visitor's workspace.
   */
  findFilesToInitInSandbox = async (
    topicId: string,
    attachmentOwner?: VisitorFileOwner,
  ): Promise<SandboxInitFileItem[]> => {
    const columns = {
      fileType: files.fileType,
      id: files.id,
      name: files.name,
      size: files.size,
      url: files.url,
    };

    const [messageFiles, sessionFiles] = await Promise.all([
      this.db
        .select(columns)
        .from(messagesFiles)
        .innerJoin(messages, eq(messagesFiles.messageId, messages.id))
        .innerJoin(files, eq(messagesFiles.fileId, files.id))
        .where(
          and(
            eq(messages.topicId, topicId),
            eq(messagesFiles.userId, this.userId),
            // A creator-owned relation is not a grant to read the visitor's file.
            attachmentOwner
              ? visitorOwnsFile(attachmentOwner)
              : or(
                  eq(files.userId, this.userId),
                  and(eq(files.workspaceId, messages.workspaceId), eq(files.visibility, 'public')),
                ),
          ),
        ),
      attachmentOwner
        ? []
        : this.db
            .select(columns)
            .from(filesToSessions)
            .innerJoin(topics, eq(topics.sessionId, filesToSessions.sessionId))
            .innerJoin(files, eq(filesToSessions.fileId, files.id))
            .where(and(eq(topics.id, topicId), eq(filesToSessions.userId, this.userId))),
    ]);

    const deduped = new Map<string, SandboxInitFileItem>();
    for (const file of [...messageFiles, ...sessionFiles]) {
      if (!deduped.has(file.id)) deduped.set(file.id, file);
    }

    return [...deduped.values()];
  };

  /**
   * Find the user-uploaded files that can be safely deleted when a topic is
   * removed: files attached to messages inside the topic that have **no other
   * reference** surviving the deletion.
   *
   * Deleting a `files` row cascades to `messages_files` and `files_to_sessions`,
   * so a file still referenced elsewhere would silently disappear from there.
   * A candidate is therefore preserved (excluded) when it is still attached:
   * - to a message in another topic (or a message with no topic),
   * - at the session level (`files_to_sessions`), which outlives a single topic,
   * - to a public Channel message (`channel_message_files`), or
   * - as a meeting recording (`meetings.audio_file_id`), which outlives the topic too.
   *
   * Session-level files are likewise never returned, matching the behaviour
   * documented on {@link findFilesToInitInSandbox}.
   */
  findDeletableFilesByTopicId = async (topicId: string): Promise<string[]> => {
    const candidates = await this.db
      .selectDistinct({ id: messagesFiles.fileId })
      .from(messagesFiles)
      .innerJoin(messages, eq(messagesFiles.messageId, messages.id))
      .where(and(eq(messages.topicId, topicId), eq(messagesFiles.userId, this.userId)));

    const candidateIds = candidates.map((row) => row.id);
    if (candidateIds.length === 0) return [];

    const [messageRefsOutsideTopic, sessionRefs, channelRefs, meetingRefs] = await Promise.all([
      // same file attached to a message in a different topic (or no topic)
      this.db
        .selectDistinct({ id: messagesFiles.fileId })
        .from(messagesFiles)
        .innerJoin(messages, eq(messagesFiles.messageId, messages.id))
        .where(
          and(
            inArray(messagesFiles.fileId, candidateIds),
            or(ne(messages.topicId, topicId), isNull(messages.topicId)),
          ),
        ),
      // same file attached at the session level — survives topic deletion
      this.db
        .selectDistinct({ id: filesToSessions.fileId })
        .from(filesToSessions)
        .where(
          and(
            inArray(filesToSessions.fileId, candidateIds),
            eq(filesToSessions.userId, this.userId),
          ),
        ),
      this.db
        .selectDistinct({ id: channelMessageFiles.fileId })
        .from(channelMessageFiles)
        .where(inArray(channelMessageFiles.fileId, candidateIds)),
      // same file is the recording of a meeting — the FK would null it out
      this.db
        .selectDistinct({ id: meetings.audioFileId })
        .from(meetings)
        .where(inArray(meetings.audioFileId, candidateIds)),
    ]);

    const referencedElsewhere = new Set<string>([
      ...messageRefsOutsideTopic.map((row) => row.id),
      ...sessionRefs.map((row) => row.id),
      ...channelRefs.map((row) => row.id),
      // `audio_file_id` is nullable; `inArray` already excludes NULL rows, the
      // filter only narrows the type for the set below.
      ...meetingRefs.map((row) => row.id).filter((id): id is string => Boolean(id)),
    ]);

    return candidateIds.filter((id) => !referencedElsewhere.has(id));
  };

  countFilesByHash = async (hash: string) => {
    const result = await this.db
      .select({
        count: count(),
      })
      .from(files)
      .where(and(eq(files.fileHash, hash)));

    return result[0].count;
  };

  update = async (id: string, value: Partial<FileItem>) =>
    this.db
      .update(files)
      .set({ ...value, updatedAt: new Date() })
      .where(and(eq(files.id, id), this.ownership()));

  /**
   * Publish a private file into the workspace. Thin wrapper around
   * `setVisibility(fileId, 'public')`; kept as a named method for the TRPC
   * `publishFileToWorkspace` procedure and existing callers.
   */
  publishToWorkspace = async (fileId: string) => this.setVisibility(fileId, 'public');

  /**
   * Flip a file's `visibility`. Bidirectional companion to `publishToWorkspace`.
   * The combined `user_id = ?` + `visibility = fromVisibility` guards lock the
   * operation to the creator's own row and make it idempotent against rows
   * already at the target visibility.
   *
   * Unpublishing is safe by design — after the flip, `buildWorkspaceWhere` and
   * any downstream file-access checks hide the file from other members on the
   * next read; blobs already fetched by clients stay cached until they expire.
   */
  setVisibility = async (fileId: string, visibility: 'private' | 'public') => {
    const fromVisibility = visibility === 'public' ? 'private' : 'public';

    return this.db.transaction(async (tx) => {
      await lockVideoTranscript(tx, fileId);
      const changed = await tx
        .update(files)
        .set({ updatedAt: new Date(), visibility })
        .where(
          and(
            eq(files.id, fileId),
            this.ownership(),
            eq(files.userId, this.userId),
            eq(files.visibility, fromVisibility),
          ),
        )
        .returning({ id: files.id });
      if (changed.length)
        await tx
          .update(documents)
          .set({ visibility, updatedAt: new Date() })
          .where(
            and(
              eq(documents.fileId, fileId),
              eq(documents.sourceType, 'file'),
              sql`${documents.metadata}->>'source' = 'video-transcript'`,
            ),
          );
      return changed;
    });
  };

  findByNames = async (fileNames: string[]) =>
    this.db.query.files.findMany({
      where: and(or(...fileNames.map((name) => like(files.name, `${name}%`))), this.ownership()),
    });

  // ========== Transfer / Copy ==========

  /**
   * Transfer a single file (not a folder — folders live in `documents` and are
   * handled by `DocumentModel.transferTo`, which already cascades into `files`
   * via `parentId`). Updates ownership + knowledgeBaseFiles linkage so the
   * file remains visible in the target scope's resource manager.
   */
  transferTo = async (
    fileId: string,
    targetWorkspaceId: string | null,
    targetUserId: string,
    targetVisibility?: 'private' | 'public',
  ): Promise<{ fileId: string }> => {
    return this.db.transaction(async (trx) => {
      await lockVideoTranscript(trx, fileId);
      const file = await trx.query.files.findFirst({
        where: and(eq(files.id, fileId), this.ownership()),
      });
      if (!file) throw new Error('File not found');

      const ownershipUpdate = { userId: targetUserId, workspaceId: targetWorkspaceId };
      // Visibility only applies when landing in a workspace.
      const visibilityUpdate =
        targetWorkspaceId && targetVisibility ? { visibility: targetVisibility } : {};

      await trx
        .update(files)
        .set({
          ...buildFileTransferUpdate(ownershipUpdate),
          ...visibilityUpdate,
          updatedAt: new Date(),
        })
        .where(eq(files.id, fileId));

      await trx
        .update(documents)
        .set({ ...ownershipUpdate, ...visibilityUpdate, updatedAt: new Date() })
        .where(
          and(
            eq(documents.fileId, fileId),
            eq(documents.sourceType, 'file'),
            sql`${documents.metadata}->>'source' = 'video-transcript'`,
          ),
        );

      // Knowledge base links are scoped per-user; keep them pointed at the new owner.
      await trx
        .update(knowledgeBaseFiles)
        .set({ userId: targetUserId })
        .where(eq(knowledgeBaseFiles.fileId, fileId));

      return { fileId };
    });
  };

  /**
   * Clone a file record into another workspace / personal scope. The physical
   * blob is shared via `fileHash` → `globalFiles`, so we only copy the row. AI
   * index references (`chunkTaskId` / `embeddingTaskId`) are reset; the new
   * scope is expected to re-index lazily.
   */
  copyToWorkspace = async (
    fileId: string,
    targetWorkspaceId: string | null,
    targetUserId: string,
    targetVisibility?: 'private' | 'public',
  ): Promise<{ fileId: string }> => {
    return this.db.transaction(async (trx) => {
      const file = await trx.query.files.findFirst({
        where: and(eq(files.id, fileId), this.ownership()),
      });
      if (!file) throw new Error('File not found');

      // Visibility only applies when landing in a workspace.
      const visibilityOverride =
        targetWorkspaceId && targetVisibility ? { visibility: targetVisibility } : {};

      const inserted = (await trx
        .insert(files)
        .values({
          chunkTaskId: null,
          clientId: null,
          embeddingTaskId: null,
          fileHash: file.fileHash,
          fileType: file.fileType,
          metadata: { ...(file.metadata as Record<string, unknown>), duplicatedFrom: file.id },
          name: file.name,
          // parentId would dangle in target scope; the user can drag it under a folder later.
          parentId: null,
          size: file.size,
          source: file.source,
          url: file.url,
          userId: targetUserId,
          workspaceId: targetWorkspaceId,
          ...visibilityOverride,
        } as NewFile)
        .returning({ id: files.id })) as { id: string }[];

      return { fileId: inserted[0]!.id };
    });
  };
}
