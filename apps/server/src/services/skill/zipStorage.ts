import type { LobeChatDatabase } from '@lobechat/database';

import { serverDBEnv } from '@/config/db';
import { SkillZipRepository } from '@/database/repositories/skillZip';

import { FileService } from '../file';

export interface SkillZipOwner {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/** Stores a skill package by content hash, for `zip_file_hash` to reference. */
export const storeSkillZip = async (
  { db, userId, workspaceId }: SkillZipOwner,
  hash: string,
  bytes: Uint8Array,
): Promise<void> => {
  const key = `skills/zip/${hash}.zip`;
  // Reserved first, so a concurrent release of the same package cannot delete this upload.
  const uploadKey = await new SkillZipRepository(db).reserve({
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
  const result: { Errors?: { Code?: string; Key?: string }[] } | undefined =
    await fileService.deleteFiles(keys);
  const errors = (result?.Errors ?? []).filter((error) => error.Code !== 'NoSuchKey');
  if (errors.length === 0) return [];

  console.error('[SkillZip] Storage refused to delete some packages:', errors);
  // An error that names no key could be about any of them.
  return errors.every((error) => error.Key) ? errors.map((error) => error.Key!) : keys;
};

/**
 * Deletes the packages of dropped skill versions that nothing else uses. Call
 * it once the write that dropped them has committed. That write already
 * succeeded, so a failure here is logged and leaves the packages in storage.
 */
export const releaseSkillZips = async (
  { db, userId, workspaceId }: SkillZipOwner,
  hashes: string[],
): Promise<void> => {
  if (hashes.length === 0 || !serverDBEnv.REMOVE_GLOBAL_FILE) return;
  try {
    const fileService = new FileService(db, userId, workspaceId);
    await new SkillZipRepository(db).releaseUnused(hashes, (keys) =>
      deleteObjects(fileService, keys),
    );
  } catch (error) {
    console.error('[SkillZip] Failed to release the packages of dropped versions:', error);
  }
};
