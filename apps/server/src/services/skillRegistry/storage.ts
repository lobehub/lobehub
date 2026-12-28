import type { LobeChatDatabase } from '@lobechat/database';
import type { SkillResourceMeta } from '@lobechat/types';

import { FileModel } from '@/database/models/file';

import { FileService } from '../file';
import { SkillResourceService } from '../skill/resource';
import { releaseSkillZips, storeSkillZip } from '../skill/zipStorage';

interface StorageOwner {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * Object storage a registry skill's package goes through: each file beside
 * `SKILL.md` is stored by content hash (`skills/source_files/blobs/<hash>`)
 * for incremental writes and `readReference`; zipped archives are materialized
 * lazily on demand and released when versions drop. One seam, so tests can
 * stand in for storage without an S3 behind it.
 */
export const skillRegistryStorage = {
  findUrlsByHashes: (owner: StorageOwner, hashes: string[]): Promise<Map<string, string>> =>
    new FileModel(owner.db, owner.userId, owner.workspaceId).findUrlsByHashes(hashes),

  readByHash: (owner: StorageOwner, fileHash: string): Promise<Uint8Array> =>
    new FileService(owner.db, owner.userId, owner.workspaceId).getFileByteArrayByHash(fileHash),

  readByUrl: (owner: StorageOwner, url: string): Promise<Uint8Array> =>
    new FileService(owner.db, owner.userId, owner.workspaceId).getFileByteArray(url),

  storeFiles: (
    owner: StorageOwner,
    zipHash: string | null,
    files: Map<string, Buffer>,
    current?: Record<string, SkillResourceMeta> | null,
  ): Promise<Record<string, SkillResourceMeta>> =>
    new SkillResourceService(owner.db, owner.userId, owner.workspaceId).storeResources(
      zipHash,
      files,
      current,
    ),

  /** Deletes the zips of dropped versions that nothing else uses. */
  releaseZips: releaseSkillZips,

  storeZip: storeSkillZip,
};
