import type { LobeChatDatabase } from '@lobechat/database';

import { serverDBEnv } from '@/config/db';
import { SkillStorageRepository } from '@/database/repositories/skillStorage';
import type { DroppedSkillVersion } from '@/database/utils/skillVersionRetention';

import { FileService } from '../file';

/** One S3 batch delete; past it `deleteFiles` reports only its last batch's errors. */
const DELETE_BATCH_SIZE = 1000;

export interface SkillStorageOwner {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/** Stores a skill package by content hash, for `zip_file_hash` to reference. */
export const storeSkillZip = async (
  { db, userId, workspaceId }: SkillStorageOwner,
  hash: string,
  bytes: Uint8Array,
): Promise<void> => {
  const key = `skills/zip/${hash}.zip`;
  // Reserved first, so a concurrent release of the same package cannot delete this upload.
  const uploadKey = await new SkillStorageRepository(db).reserve({
    creator: userId,
    fileType: 'application/zip',
    hashId: hash,
    metadata: { dirname: 'skills/zip', filename: `${hash}.zip`, path: key },
    size: bytes.length,
    url: key,
  });
  await new FileService(db, userId, workspaceId).uploadBuffer(
    uploadKey,
    Buffer.from(bytes),
    'application/zip',
  );
};

/**
 * Deletes objects and returns the keys that are still there. A batch delete
 * resolves even when storage refuses some keys, and lists those in `Errors`.
 */
const deleteObjects = async (fileService: FileService, keys: string[]): Promise<string[]> => {
  const failed: string[] = [];
  for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
    const batch = keys.slice(i, i + DELETE_BATCH_SIZE);
    const result: { Errors?: { Code?: string; Key?: string }[] } | undefined =
      await fileService.deleteFiles(batch);
    const errors = (result?.Errors ?? []).filter((error) => error.Code !== 'NoSuchKey');
    if (errors.length === 0) continue;

    console.error('[SkillStorage] Storage refused to delete some objects:', errors);
    // An error that names no key could be about any of them.
    failed.push(...(errors.every((error) => error.Key) ? errors.map((e) => e.Key!) : batch));
  }
  return failed;
};

/**
 * Deletes what dropped skill versions held in storage and nothing else uses:
 * superseded copies of their files, then their packages. Call it once the write
 * that dropped them has committed. That write already succeeded, so a failure
 * here is logged and leaves the objects in storage.
 */
export const releaseSkillVersions = async (
  { db, userId, workspaceId }: SkillStorageOwner,
  versions: DroppedSkillVersion[],
): Promise<void> => {
  if (versions.length === 0 || !serverDBEnv.REMOVE_GLOBAL_FILE) return;
  const fileService = new FileService(db, userId, workspaceId);
  const storage = new SkillStorageRepository(db);
  try {
    await deleteObjects(fileService, await storage.findSupersededFiles(versions));
  } catch (error) {
    console.error('[SkillStorage] Failed to delete file copies of dropped versions:', error);
  }
  try {
    await storage.releaseUnusedZips(
      versions.flatMap((version) => version.zipFileHash ?? []),
      (keys) => deleteObjects(fileService, keys),
    );
  } catch (error) {
    console.error('[SkillStorage] Failed to release packages of dropped versions:', error);
  }
};
