import type { LobeChatDatabase, Transaction } from '../type';
import { FileModel } from './file';

interface StoredGenerationAsset {
  coverUrl?: string | null;
  thumbnailUrl?: string | null;
  url?: string | null;
}

export interface DeletedGenerationRow {
  asset: unknown;
  fileId: string | null;
}

/**
 * Releases what deleted generations held in storage.
 *
 * A generation's main asset is also a `files` row (`createAssetAndFile`), and storage usage sums
 * those rows. Removing only the stored object leaves the row counted forever, and may delete
 * bytes another `files` row still shares through `global_files`. So the row goes through
 * `FileModel.deleteMany`, which reports the objects nothing references any more.
 *
 * Returns:
 * - Storage keys safe to remove after the caller's transaction commits.
 */
export const releaseGenerationStorage = async (
  db: LobeChatDatabase | Transaction,
  params: {
    generations: DeletedGenerationRow[];
    removeGlobalFile: boolean;
    userId: string;
    workspaceId?: string;
  },
): Promise<string[]> => {
  const { generations, removeGlobalFile, userId, workspaceId } = params;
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
    const fileModel = new FileModel(db as LobeChatDatabase, userId, workspaceId);
    const released = await fileModel.deleteMany([...fileIds], removeGlobalFile);
    for (const file of released) if (file.url) keys.push(file.url);
  }

  return keys;
};
