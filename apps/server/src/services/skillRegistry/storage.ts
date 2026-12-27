import type { LobeChatDatabase } from '@lobechat/database';
import type { SkillResourceMeta } from '@lobechat/types';

import { FileService } from '../file';
import { SkillResourceService } from '../skill/resource';
import { releaseSkillZips, storeSkillZip } from '../skill/zipStorage';

interface StorageOwner {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * Object storage a registry skill's package goes through: the zip each
 * version publishes (a `global_files` row by hash) and each file beside
 * `SKILL.md`, stored by content hash for `readReference`. One seam, so tests
 * can stand in for storage without an S3 behind it.
 */
export const skillRegistryStorage = {
  readByHash: (owner: StorageOwner, fileHash: string): Promise<Uint8Array> =>
    new FileService(owner.db, owner.userId, owner.workspaceId).getFileByteArrayByHash(fileHash),

  storeFiles: (
    owner: StorageOwner,
    zipHash: string,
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
