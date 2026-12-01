import { FileModel } from '../../models/file';
import { GenerationBatchModel } from '../../models/generationBatch';
import { GenerationTopicModel } from '../../models/generationTopic';
import type { GenerationItem } from '../../schemas/generation';
import type { LobeChatDatabase } from '../../type';

type DeletedGeneration = Pick<GenerationItem, 'asset' | 'fileId'>;

interface StoredGenerationAsset {
  coverUrl?: string | null;
  thumbnailUrl?: string | null;
  url?: string | null;
}

/**
 * Deletes generation batches and topics together with the files their generations produced.
 *
 * A generation's main asset is also a `files` row (`GenerationModel.createAssetAndFile`), and
 * storage usage sums those rows. Removing only the stored object leaves the row counted forever,
 * and may delete bytes another `files` row still shares through `global_files`. The batch / topic
 * and the file rows are separate aggregates, so the unit of work lives here: the model deletes its
 * own rows, then `FileModel.deleteMany` releases the files, in one transaction.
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
        filesToDelete: coverUrl ? [coverUrl, ...generationKeys] : generationKeys,
      };
    });

  /**
   * Deletes the generations' `files` rows and collects the storage keys nothing references any
   * more: objects whose global file became unreferenced, plus thumbnails and covers, which only
   * the generation itself points at.
   */
  private releaseStorage = async (
    db: LobeChatDatabase,
    generations: DeletedGeneration[],
    removeGlobalFile: boolean,
  ): Promise<string[]> => {
    const keys: string[] = [];
    const fileIds = new Set<string>();

    for (const { asset, fileId } of generations) {
      const stored = asset as StoredGenerationAsset | null;
      if (fileId) fileIds.add(fileId);
      // Without a `files` row the main object is this generation's alone.
      else if (stored?.url) keys.push(stored.url);
      if (stored?.thumbnailUrl) keys.push(stored.thumbnailUrl);
      if (stored?.coverUrl) keys.push(stored.coverUrl);
    }

    if (fileIds.size > 0) {
      const fileModel = new FileModel(db, this.userId, this.workspaceId);
      const released = await fileModel.deleteMany([...fileIds], removeGlobalFile);
      for (const file of released) if (file.url) keys.push(file.url);
    }

    return keys;
  };
}
