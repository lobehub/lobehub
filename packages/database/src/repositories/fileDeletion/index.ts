import { FileSource } from '@lobechat/types';
import type { SQL } from 'drizzle-orm';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import pMap from 'p-map';

import type { FileItem } from '../../schemas';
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
  meetings,
  messagesFiles,
  messageTTS,
  verifyEvidence,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { notAgentShareFile } from '../../utils/fileVisibility';
import { buildWorkspaceWhere } from '../../utils/workspace';
import {
  findToolResultImageFileIds,
  toolResultFileUnreferenced,
  type ToolResultImageScope,
} from './toolResultImages';

const CHUNK_DELETE_BATCH_SIZE = 1000;
const CHUNK_DELETE_CONCURRENCY = 3;

/**
 * Delete the chunks, embeddings and chunk links derived from these files.
 *
 * Returns:
 * - The ids of the chunks removed.
 */
export const deleteFileChunks = async (trx: Transaction, fileIds: string[]) => {
  const relatedChunks = await trx
    .select({ chunkId: fileChunks.chunkId })
    .from(fileChunks)
    .where(inArray(fileChunks.fileId, fileIds));

  const chunkIds = relatedChunks.map((c) => c.chunkId).filter(Boolean) as string[];
  if (chunkIds.length === 0) return;

  const batches: string[][] = [];
  for (let i = 0; i < chunkIds.length; i += CHUNK_DELETE_BATCH_SIZE) {
    batches.push(chunkIds.slice(i, i + CHUNK_DELETE_BATCH_SIZE));
  }
  await pMap(
    batches,
    async (batchChunkIds) => {
      // Dependents first, then the chunks themselves.
      await trx.delete(embeddings).where(inArray(embeddings.chunkId, batchChunkIds));
      await trx.delete(documentChunks).where(inArray(documentChunks.chunkId, batchChunkIds));
      await trx.delete(chunks).where(inArray(chunks.id, batchChunkIds));
    },
    { concurrency: CHUNK_DELETE_CONCURRENCY },
  );

  await trx.delete(fileChunks).where(inArray(fileChunks.fileId, fileIds));

  return chunkIds;
};

/**
 * Hashes a custom emoji still draws its image from. Emojis reference the blob directly, so it
 * must outlive every `files` row, including the uploader's.
 */
export const findEmojiReferences = async (db: Transaction, hashList: string[]) => {
  if (hashList.length === 0) return [];
  const rows = await db
    .selectDistinct({ fileHash: customEmojis.fileHash })
    .from(customEmojis)
    .where(inArray(customEmojis.fileHash, hashList));
  return rows.map((row) => row.fileHash);
};

/** Content references across all users keep a file alive, even when hidden from the caller. */
export const findReferencedFileIds = async (trx: Transaction, ids: string[]) => {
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
      trx.select({ id: messageTTS.fileId }).from(messageTTS).where(inArray(messageTTS.fileId, ids)),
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
 * Deletes `files` rows together with what they own across aggregates: their
 * chunks, the mirror documents and chunk / embedding tasks derived from them,
 * and the `global_files` rows no remaining row or custom emoji still uses.
 *
 * Every method runs in one transaction (a savepoint inside a caller's) and
 * returns the rows whose stored object the caller removes once it commits.
 * `FileModel.deleteMany` forwards here.
 */
export class FileDeletionRepository {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  private ownership = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, files);

  /** Delete the caller's library files (agent-share uploads excluded). */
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

    return this.db.transaction(async (trx) => {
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
        const referencedIds = await findReferencedFileIds(
          trx,
          fileList.map(({ id }) => id),
        );
        fileList = fileList.filter(({ id }) => !referencedIds.has(id));
      }

      return this.deleteRows(trx, fileList, removeGlobalFile);
    });
  };

  /**
   * Delete the uploads visitors made through the shares of these agents. They
   * sit under the agent owner for storage accounting but never surface in the
   * owner's library, so only the agent's own permanent delete can release them.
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

      const removed = await this.deleteRows(trx, fileList, removeGlobalFile);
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
  findToolResultImageFileIds = (scope: ToolResultImageScope): Promise<string[]> =>
    findToolResultImageFileIds(
      this.db,
      { userId: this.userId, workspaceId: this.workspaceId },
      scope,
    );

  /** Delete tool-result uploads nothing shows anymore (see {@link toolResultFileUnreferenced}). */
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

      return this.deleteRows(trx, fileList, removeGlobalFile);
    });
  };

  /**
   * Delete the rows among `ids` that still satisfy `condition`, re-checked under
   * a row lock, so a reference written since the caller's scan keeps its file.
   * For one-off cleanups of files nothing references any more.
   *
   * Returns:
   * - `deleted`: the rows removed.
   * - `released`: rows whose stored object to remove after commit — a hashed row
   *   whose global object became unreferenced, or an unhashed row whose key no
   *   remaining row uses.
   */
  deleteStillMatching = async (
    ids: string[],
    condition: SQL | undefined,
    removeGlobalFile: boolean = true,
  ): Promise<{ deleted: FileItem[]; released: FileItem[] }> => {
    if (ids.length === 0) return { deleted: [], released: [] };

    return this.db.transaction(async (trx) => {
      const fileList = await trx
        .select()
        .from(files)
        .where(and(inArray(files.id, ids), this.ownership(), condition))
        .orderBy(asc(files.id))
        .for('update');

      const released = await this.deleteRows(trx, fileList, removeGlobalFile);

      const unhashed = fileList.filter((file) => !file.fileHash);
      if (!removeGlobalFile || unhashed.length === 0) return { deleted: fileList, released };

      const stillUsed = await trx
        .selectDistinct({ url: files.url })
        .from(files)
        .where(
          inArray(
            files.url,
            unhashed.map((file) => file.url),
          ),
        );
      const stillUsedUrls = new Set(stillUsed.map((row) => row.url));

      return {
        deleted: fileList,
        released: [...released, ...unhashed.filter((file) => !stillUsedUrls.has(file.url))],
      };
    });
  };

  /**
   * Delete already-authorized file rows with their chunks, mirror documents and
   * async tasks, then drop the global objects no remaining row or emoji uses.
   *
   * Returns:
   * - Rows whose backing global object became unreferenced.
   */
  private deleteRows = async (
    trx: Transaction,
    fileList: FileItem[],
    removeGlobalFile: boolean,
  ): Promise<FileItem[]> => {
    if (fileList.length === 0) return [];

    const targetIds = fileList.map((file) => file.id);
    const hashList = fileList.map((file) => file.fileHash!).filter(Boolean);

    await deleteFileChunks(trx, targetIds);

    // Mirror documents (sourceType='file') would otherwise linger as orphans
    // with fileId set to null after the file row is removed.
    await trx
      .delete(documents)
      .where(
        and(
          inArray(documents.fileId, targetIds),
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, documents),
          eq(documents.sourceType, 'file'),
        ),
      );

    const taskIds = fileList
      .flatMap((file) => [file.chunkTaskId, file.embeddingTaskId])
      .filter((taskId): taskId is string => Boolean(taskId));
    if (taskIds.length > 0) {
      await trx.delete(asyncTasks).where(inArray(asyncTasks.id, taskIds));
    }

    await trx.delete(files).where(and(inArray(files.id, targetIds), this.ownership()));

    // If global files don't need to be deleted, no storage object should be removed.
    if (!removeGlobalFile || hashList.length === 0) return [];

    const remainingFiles = await trx
      .select({ fileHash: files.fileHash })
      .from(files)
      .where(inArray(files.fileHash, hashList));
    const usedHashes = new Set(remainingFiles.map((file) => file.fileHash));
    for (const hash of await findEmojiReferences(trx, hashList)) usedHashes.add(hash);

    const hashesToDelete = hashList.filter((hash) => !usedHashes.has(hash));
    if (hashesToDelete.length === 0) return [];

    await trx.delete(globalFiles).where(inArray(globalFiles.hashId, hashesToDelete));

    const hashesToDeleteSet = new Set(hashesToDelete);
    // Return only files whose backing global object became unreferenced.
    return fileList.filter((file) => file.fileHash && hashesToDeleteSet.has(file.fileHash));
  };
}
