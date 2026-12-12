import { eq, inArray } from 'drizzle-orm';

import { FileModel } from '../../models/file';
import { GenerationBatchModel } from '../../models/generationBatch';
import { GenerationTopicModel } from '../../models/generationTopic';
import { files, globalFiles } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import type { DeletedGeneration } from '../../types/generation';

interface StoredGenerationAsset {
  coverUrl?: string | null;
  /** Layer decomposition layers, each a `files` row of its own (`fileId`) */
  layers?: { fileId?: string | null; thumbnailUrl?: string | null; url?: string | null }[] | null;
  thumbnailUrl?: string | null;
  url?: string | null;
}

/**
 * Deletes generation batches and topics together with the files their generations produced.
 *
 * A generation's main asset and each decomposition layer are also `files` rows
 * (`GenerationModel.createAssetAndFile`), and
 * storage usage sums those rows. Removing only the stored object leaves the row counted forever,
 * and may delete bytes another `files` row still shares through `global_files`. The batch / topic
 * and the file rows are separate aggregates, so the unit of work lives here: the model deletes its
 * own rows, then `FileModel.deleteMany` releases only unreferenced files, in one transaction.
 *
 * Returns, for each delete, the storage keys safe to remove once the transaction has committed.
 */
export class GenerationDeletionRepo {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  deleteBatch = async (id: string, removeGlobalFile: boolean = true) =>
    this.db.transaction(async (trx) => {
      const db = trx as unknown as LobeChatDatabase;
      const deleted = await new GenerationBatchModel(db, this.userId, this.workspaceId).delete(id);
      if (!deleted) return;

      const filesToDelete = await this.releaseStorage(db, deleted.generations, removeGlobalFile);

      return { deletedBatch: deleted.deletedBatch, filesToDelete };
    });

  deleteTopic = async (id: string, removeGlobalFile: boolean = true) =>
    this.db.transaction(async (trx) => {
      const db = trx as unknown as LobeChatDatabase;
      const deleted = await new GenerationTopicModel(db, this.userId, this.workspaceId).delete(id);
      if (!deleted) return;

      const generationKeys = await this.releaseStorage(db, deleted.generations, removeGlobalFile);
      const { coverUrl } = deleted.deletedTopic;

      return {
        deletedTopic: deleted.deletedTopic,
        filesToDelete:
          removeGlobalFile && coverUrl ? [coverUrl, ...generationKeys] : generationKeys,
      };
    });

  /**
   * Surviving content owns its files independently of the deleted generation. Storage keys are
   * checked separately: identical bytes can have distinct upload keys, and a thumbnail can be
   * the same object as the main image.
   */
  private releaseStorage = async (
    db: LobeChatDatabase,
    generations: DeletedGeneration[],
    removeGlobalFile: boolean,
  ): Promise<string[]> => {
    const keys = new Set<string>();
    const fileIds = new Set<string>();

    for (const { asset, fileId } of generations) {
      const stored = asset as StoredGenerationAsset | null;
      if (fileId) fileIds.add(fileId);
      if (stored?.url) keys.add(stored.url);
      if (stored?.thumbnailUrl) keys.add(stored.thumbnailUrl);
      if (stored?.coverUrl) keys.add(stored.coverUrl);
      for (const layer of stored?.layers ?? []) {
        if (layer.fileId) fileIds.add(layer.fileId);
        if (layer.url) keys.add(layer.url);
        if (layer.thumbnailUrl) keys.add(layer.thumbnailUrl);
      }
    }

    if (fileIds.size > 0) {
      // Preserve the canonical global key before its final file reference can remove that row.
      const storedFiles = await db
        .select({ globalUrl: globalFiles.url, url: files.url })
        .from(files)
        .leftJoin(globalFiles, eq(files.fileHash, globalFiles.hashId))
        .where(inArray(files.id, [...fileIds]));
      for (const file of storedFiles) {
        if (file.url) keys.add(file.url);
        if (file.globalUrl) keys.add(file.globalUrl);
      }
      const fileModel = new FileModel(db, this.userId, this.workspaceId);
      await fileModel.deleteMany([...fileIds], removeGlobalFile, { onlyUnreferenced: true });
    }

    if (!removeGlobalFile || keys.size === 0) return [];

    // Deliberately unscoped: another workspace/user can still own the same object.
    const referenced = await db
      .select({ url: files.url })
      .from(files)
      .where(inArray(files.url, [...keys]))
      .union(
        db
          .select({ url: globalFiles.url })
          .from(globalFiles)
          .where(inArray(globalFiles.url, [...keys])),
      );
    const usedKeys = new Set(referenced.map(({ url }) => url));
    return [...keys].filter((key) => !usedKeys.has(key));
  };
}
