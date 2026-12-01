import type { FileAccessScope, QueryFileListParams } from '@lobechat/types';
import {
  FileSource,
  FilesTabs,
  getAgentShareFileProvenance,
  ordinaryFileAccessScope,
  SortType,
} from '@lobechat/types';
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  like,
  ne,
  notExists,
  or,
  sql,
  sum,
} from 'drizzle-orm';

import type { FileItem, NewFile, NewGlobalFile } from '../../schemas';
import {
  agentsFiles,
  agentShares,
  asyncTasks,
  channelMessageFiles,
  chunks,
  customEmojis,
  documentChunks,
  documents,
  embeddings,
  fileChunks,
  files,
  filesToSessions,
  generations,
  globalFiles,
  knowledgeBaseFiles,
  knowledgeBases,
  meetings,
  messages,
  messagesFiles,
  messageTTS,
  topics,
  users,
  verifyEvidence,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { buildFileCategoryFilter } from '../../utils/fileTypeCategory';
import {
  fileMatchesAccessScope,
  libraryVisibleFile,
  notAgentShareFile,
  ownChatAttachment,
} from '../../utils/fileVisibility';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../../utils/workspace';
import { findToolResultImageFileIds, toolResultFileUnreferenced } from './toolResultImages';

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

  create = async (
    params: Omit<NewFile, 'id' | 'userId'> & {
      id?: string;
      knowledgeBaseId?: string;
      parentId?: string;
    },
    insertToGlobalFiles?: boolean,
    trx?: Transaction,
  ): Promise<{ id: string }> => {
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
            { ...params },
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

  private deleteInTransaction = async (
    id: string,
    removeGlobalFile: boolean,
    tx: Transaction,
    accessScope: FileAccessScope,
  ) => {
    // In pglite environment, non-transactional operations cannot be used within a transaction as it will block
    const file = await this.findById(id, { accessScope, transaction: tx });
    if (!file) return;

    const fileHash = file.fileHash;

    // 1. Delete related chunks
    await this.deleteFileChunks(tx, [id]);

    // 2. Delete mirror documents whose source is this file. Without this,
    // documents.fileId would be set null by FK and leave orphan rows behind
    // (still indexed by BM25, still occupying KB slots).
    await tx
      .delete(documents)
      .where(
        and(
          eq(documents.fileId, id),
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, documents),
          eq(documents.sourceType, 'file'),
        ),
      );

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
    const executeInTransaction = (tx: Transaction) =>
      this.deleteInTransaction(id, removeGlobalFile, tx, accessScope);

    return transaction
      ? executeInTransaction(transaction)
      : this.db.transaction(executeInTransaction);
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
    return this.db.transaction(async (trx) => {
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

      if ((await this.findReferencedFileIds(trx, [id])).size > 0) return;

      return this.deleteInTransaction(id, removeGlobalFile, trx, accessScope);
    });
  };

  /** Content references across all users keep a file alive, even when hidden from the caller. */
  private findReferencedFileIds = async (trx: Transaction, ids: string[]) => {
    const references = await trx
      .select({ id: documents.fileId })
      .from(documents)
      .where(inArray(documents.fileId, ids))
      .union(
        trx
          .select({ id: messagesFiles.fileId })
          .from(messagesFiles)
          .where(inArray(messagesFiles.fileId, ids)),
      )
      .union(
        trx
          .select({ id: channelMessageFiles.fileId })
          .from(channelMessageFiles)
          .where(inArray(channelMessageFiles.fileId, ids)),
      )
      .union(
        trx
          .select({ id: filesToSessions.fileId })
          .from(filesToSessions)
          .where(inArray(filesToSessions.fileId, ids)),
      )
      .union(
        trx
          .select({ id: knowledgeBaseFiles.fileId })
          .from(knowledgeBaseFiles)
          .where(inArray(knowledgeBaseFiles.fileId, ids)),
      )
      .union(
        trx
          .select({ id: agentsFiles.fileId })
          .from(agentsFiles)
          .where(inArray(agentsFiles.fileId, ids)),
      )
      .union(
        trx
          .select({ id: generations.fileId })
          .from(generations)
          .where(inArray(generations.fileId, ids)),
      )
      .union(
        trx
          .select({ id: messageTTS.fileId })
          .from(messageTTS)
          .where(inArray(messageTTS.fileId, ids)),
      )
      .union(
        trx
          .select({ id: verifyEvidence.fileId })
          .from(verifyEvidence)
          .where(inArray(verifyEvidence.fileId, ids)),
      )
      .union(
        trx
          .select({ id: meetings.audioFileId })
          .from(meetings)
          .where(inArray(meetings.audioFileId, ids)),
      );
    return new Set(references.map(({ id }) => id));
  };

  /**
   * Hashes a custom emoji still draws its image from. Emojis reference the blob directly, so it
   * must outlive every `files` row, including the uploader's.
   */
  private findEmojiReferences = async (db: Transaction, hashList: string[]) => {
    if (hashList.length === 0) return [];
    const rows = await db
      .selectDistinct({ fileHash: customEmojis.fileHash })
      .from(customEmojis)
      .where(inArray(customEmojis.fileHash, hashList));
    return rows.map((row) => row.fileHash);
  };

  private hasEmojiReference = async (db: Transaction, hashList: string[]) =>
    (await this.findEmojiReferences(db, hashList)).length > 0;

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
   * Bytes occupied by one agent share's visitor uploads: this user's rows
   * whose provenance names `shareId`. Backs the share's
   * `maxFileStorage` cap (`shareChat.createUploadUrl`), so it accepts the
   * reservation transaction to be counted inside it.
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

  deleteMany = async (
    ids: string[],
    removeGlobalFile: boolean = true,
    options?: {
      /** Reclaim generated/transient files without deleting content that still owns them. */
      onlyUnreferenced?: boolean;
      restrictToCreator?: boolean;
    },
  ) => {
    if (ids.length === 0) return [];

    return await this.db.transaction(async (trx) => {
      // 1. First get the file list to return the deleted files
      let fileList = await trx
        .select()
        .from(files)
        .where(
          and(
            inArray(files.id, ids),
            this.ownership(),
            notAgentShareFile(files.metadata),
            // Workspace bulk deletes from non-owner members only touch their own rows.
            options?.restrictToCreator ? eq(files.userId, this.userId) : undefined,
          ),
        )
        .orderBy(files.id)
        .for('update');

      // File locks conflict with FK inserts, so a concurrent attachment cannot be lost.
      if (options?.onlyUnreferenced && fileList.length > 0) {
        const referencedIds = await this.findReferencedFileIds(
          trx,
          fileList.map(({ id }) => id),
        );
        fileList = fileList.filter(({ id }) => !referencedIds.has(id));
      }

      return this.deleteFileRows(trx, fileList, removeGlobalFile);
    });
  };

  /**
   * Delete the uploads visitors made through the shares of these agents. They
   * sit under the agent owner for storage accounting but never surface in the
   * owner's library, so only the agent's own permanent delete can release them.
   *
   * Returns:
   * - Rows whose storage object should be removed after commit.
   */
  deleteAgentShareFilesByAgents = async (agentIds: string[], removeGlobalFile: boolean = true) => {
    if (agentIds.length === 0) return [];

    return this.db.transaction(async (trx) => {
      const fileList = await trx
        .select()
        .from(files)
        .where(
          and(
            this.ownership(),
            inArray(
              sql`${files.metadata} -> 'agentShare' ->> 'shareId'`,
              trx
                .select({ id: sql`${agentShares.id}::text` })
                .from(agentShares)
                .where(inArray(agentShares.agentId, agentIds)),
            ),
          ),
        );

      const removed = await this.deleteFileRows(trx, fileList, removeGlobalFile);
      // A share upload without a hash owns a key under its share's prefix alone.
      const unhashed = removeGlobalFile ? fileList.filter((file) => !file.fileHash) : [];
      return [...removed, ...unhashed];
    });
  };

  /**
   * Ids of the tool-result images the matching messages show. Read before those
   * messages are deleted; pass the ids to {@link deleteUnreferencedToolResultFiles}
   * once they are gone.
   */
  findToolResultImageFileIds = (scope: {
    agentIds?: string[];
    messageIds?: string[];
    topicIds?: string[];
  }): Promise<string[]> =>
    findToolResultImageFileIds(
      this.db,
      { userId: this.userId, workspaceId: this.workspaceId },
      scope,
    );

  /**
   * Delete tool-result uploads nothing shows anymore (see {@link toolResultFileUnreferenced}).
   *
   * Returns:
   * - Rows whose storage object should be removed after commit.
   */
  deleteUnreferencedToolResultFiles = async (ids: string[], removeGlobalFile: boolean = true) => {
    if (ids.length === 0) return [];

    return this.db.transaction(async (trx) => {
      const fileList = await trx
        .select()
        .from(files)
        .where(
          and(
            inArray(files.id, ids),
            this.ownership(),
            eq(files.source, FileSource.ToolResult),
            toolResultFileUnreferenced(trx),
          ),
        );

      return this.deleteFileRows(trx, fileList, removeGlobalFile);
    });
  };

  /**
   * Delete already-authorized file rows with their chunks, mirror documents
   * and async tasks, then drop the global objects no remaining row or emoji
   * still uses.
   *
   * Returns:
   * - Rows whose backing global object became unreferenced.
   */
  private deleteFileRows = async (
    trx: Transaction,
    fileList: FileItem[],
    removeGlobalFile: boolean,
  ): Promise<FileItem[]> => {
    if (fileList.length === 0) return [];

    const targetIds = fileList.map((file) => file.id);

    // Extract file hashes that need to be checked
    const hashList = fileList.map((file) => file.fileHash!).filter(Boolean);

    // 1. Delete related chunks
    await this.deleteFileChunks(trx, targetIds);

    // 2. Delete mirror documents (sourceType='file') so they don't linger as
    // orphans with fileId set to null after the file row is removed.
    await trx
      .delete(documents)
      .where(
        and(
          inArray(documents.fileId, targetIds),
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, documents),
          eq(documents.sourceType, 'file'),
        ),
      );

    // 3. Delete chunk/embedding asyncTasks attached to these files.
    const taskIds = fileList
      .flatMap((file) => [file.chunkTaskId, file.embeddingTaskId])
      .filter((taskId): taskId is string => Boolean(taskId));
    if (taskIds.length > 0) {
      await trx.delete(asyncTasks).where(inArray(asyncTasks.id, taskIds));
    }

    // 4. Delete file records
    await trx.delete(files).where(and(inArray(files.id, targetIds), this.ownership()));

    // If global files don't need to be deleted, no storage object should be removed.
    if (!removeGlobalFile || hashList.length === 0) return [];

    // 5. Find hashes that are no longer referenced
    const remainingFiles = await trx
      .select({
        fileHash: files.fileHash,
      })
      .from(files)
      .where(inArray(files.fileHash, hashList));

    // Put still-in-use hashes into a Set for quick lookup
    const usedHashes = new Set(remainingFiles.map((file) => file.fileHash));
    for (const hash of await this.findEmojiReferences(trx, hashList)) usedHashes.add(hash);

    // Find hashes to delete (those no longer used by any file)
    const hashesToDelete = hashList.filter((hash) => !usedHashes.has(hash));

    if (hashesToDelete.length === 0) return [];

    // 6. Delete global files that are no longer referenced
    await trx.delete(globalFiles).where(inArray(globalFiles.hashId, hashesToDelete));

    const hashesToDeleteSet = new Set(hashesToDelete);

    // Return only files whose backing global object became unreferenced.
    return fileList.filter((file) => file.fileHash && hashesToDeleteSet.has(file.fileHash));
  };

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
   */
  findFilesToInitInSandbox = async (topicId: string): Promise<SandboxInitFileItem[]> => {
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
        .where(and(eq(messages.topicId, topicId), eq(messagesFiles.userId, this.userId))),
      this.db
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

    return this.db
      .update(files)
      .set({ updatedAt: new Date(), visibility })
      .where(
        and(
          eq(files.id, fileId),
          this.ownership(),
          eq(files.userId, this.userId),
          eq(files.visibility, fromVisibility),
        ),
      );
  };

  findByNames = async (fileNames: string[]) =>
    this.db.query.files.findMany({
      where: and(or(...fileNames.map((name) => like(files.name, `${name}%`))), this.ownership()),
    });

  // Abstract common method for deleting chunks
  private deleteFileChunks = async (trx: Transaction, fileIds: string[]) => {
    // Get all chunk IDs related to the files to be deleted (knowledge base protection logic removed)
    const relatedChunks = await trx
      .select({ chunkId: fileChunks.chunkId })
      .from(fileChunks)
      .where(inArray(fileChunks.fileId, fileIds));

    const chunkIds = relatedChunks.map((c) => c.chunkId).filter(Boolean) as string[];

    if (chunkIds.length === 0) return;

    // Batch processing configuration
    const BATCH_SIZE = 1000;
    const MAX_CONCURRENT_BATCHES = 3;

    // Process in batches concurrently
    for (let i = 0; i < chunkIds.length; i += BATCH_SIZE * MAX_CONCURRENT_BATCHES) {
      const batchPromises = [];

      // Create multiple parallel batches
      for (let j = 0; j < MAX_CONCURRENT_BATCHES; j++) {
        const startIdx = i + j * BATCH_SIZE;
        if (startIdx >= chunkIds.length) break;

        const batchChunkIds = chunkIds.slice(startIdx, startIdx + BATCH_SIZE);

        // Process each batch in the correct deletion order.
        const batchPromise = (async () => {
          await trx.delete(embeddings).where(inArray(embeddings.chunkId, batchChunkIds));
          await trx.delete(documentChunks).where(inArray(documentChunks.chunkId, batchChunkIds));
          await trx.delete(chunks).where(inArray(chunks.id, batchChunkIds));
        })();

        batchPromises.push(batchPromise);
      }

      // Wait for all tasks in the current batch to complete
      await Promise.all(batchPromises);
    }

    // 4. Finally delete fileChunks association table records
    await trx.delete(fileChunks).where(inArray(fileChunks.fileId, fileIds));

    return chunkIds;
  };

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
        .set({ ...ownershipUpdate, ...visibilityUpdate, updatedAt: new Date() })
        .where(eq(files.id, fileId));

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
