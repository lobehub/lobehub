import { and, inArray, like, lt, sql } from 'drizzle-orm';

import {
  agentSkills,
  agentSkillVersions,
  customEmojis,
  files,
  globalFiles,
  type NewGlobalFile,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { type DroppedSkillVersion, skillZipReservedSince } from '../../utils/skillVersionRetention';

/** Where skill packages live in object storage; nothing outside it is ever released here. */
const SKILL_ZIP_PREFIX = 'skills/zip/';
/** Where the files beside `SKILL.md` live: `<prefix><zip hash>/<path>`. */
export const SKILL_FILE_PREFIX = 'skills/source_files/';
/** Packages one transaction locks while it deletes their objects. */
const RELEASE_BATCH_SIZE = 200;

/** Deletes objects by key, and names the keys storage refused to delete. */
export type DeleteObjects = (keys: string[]) => Promise<string[]>;

/**
 * What skill versions hold in object storage, by content hash (`global_files`):
 * the packages (`skills/zip/<hash>.zip`) and the files beside `SKILL.md`.
 *
 * A package is stored by content hash, so versions, skills and users share it,
 * and it is stored before the version that references it exists. A writer
 * therefore {@link reserve}s the hash before uploading, and
 * {@link releaseUnusedZips} deletes the object while it holds the row's lock:
 * whichever comes second sees what the first one did.
 */
export class SkillStorageRepository {
  constructor(private readonly db: LobeChatDatabase) {}

  /**
   * Records a package about to be uploaded. Call it before the upload, not after.
   *
   * A skill may ship the same zip as one of its files, which only its
   * `resources` JSON records. The row then stays at that file's key, outside
   * what {@link releaseUnusedZips} may delete.
   *
   * Returns:
   * - The key to upload the package to.
   */
  reserve = async (file: NewGlobalFile): Promise<string> => {
    const isSkillFile = like(globalFiles.url, `${SKILL_FILE_PREFIX}%`);
    const [row] = await this.db
      .insert(globalFiles)
      .values(file)
      .onConflictDoUpdate({
        set: {
          accessedAt: sql`now()`,
          metadata: sql`CASE WHEN ${isSkillFile} THEN ${globalFiles.metadata} ELSE excluded.metadata END`,
          url: sql`CASE WHEN ${isSkillFile} THEN ${globalFiles.url} ELSE excluded.url END`,
        },
        target: globalFiles.hashId,
      })
      .returning({ url: globalFiles.url });
    return row.url;
  };

  /**
   * Deletes the packages among `hashes` that nothing references any more, with
   * their objects. Call it after the transaction that dropped the references
   * has committed: an object cannot be rolled back.
   *
   * Returns:
   * - The hashes released.
   */
  releaseUnusedZips = async (hashes: string[], deleteObjects: DeleteObjects): Promise<string[]> => {
    const candidates = [...new Set(hashes)];
    const released: string[] = [];
    for (let i = 0; i < candidates.length; i += RELEASE_BATCH_SIZE)
      released.push(
        ...(await this.releaseBatch(candidates.slice(i, i + RELEASE_BATCH_SIZE), deleteObjects)),
      );
    return released;
  };

  /**
   * Storage keys of the file copies only these dropped versions left behind.
   *
   * Files are read by content hash, through the one key its `global_files` row
   * points at. A publish used to upload every file of a package again under the
   * package's own prefix and move that pointer, so the earlier copies cannot be
   * reached by anyone, whichever versions still list the same content. The key
   * the row points at is never returned: other skills may hold the content, and
   * only their `resources` say so.
   */
  findSupersededFiles = async (versions: DroppedSkillVersion[]): Promise<string[]> => {
    const copies = versions.flatMap(({ resources, zipFileHash }) =>
      zipFileHash
        ? Object.entries(resources ?? {}).map(([path, { fileHash }]) => ({
            fileHash,
            key: `${SKILL_FILE_PREFIX}${zipFileHash}/${path}`,
          }))
        : [],
    );
    if (copies.length === 0) return [];

    const rows = await this.db
      .select({ hash: globalFiles.hashId, url: globalFiles.url })
      .from(globalFiles)
      .where(
        and(
          inArray(globalFiles.hashId, [...new Set(copies.map((copy) => copy.fileHash))]),
          like(globalFiles.url, `${SKILL_FILE_PREFIX}%`),
        ),
      );
    const current = new Map(rows.map((row) => [row.hash, row.url]));
    const pointedAt = new Set(current.values());

    return [
      ...new Set(
        copies
          .filter(({ fileHash, key }) => current.has(fileHash) && !pointedAt.has(key))
          .map((copy) => copy.key),
      ),
    ];
  };

  private releaseBatch = (hashes: string[], deleteObjects: DeleteObjects): Promise<string[]> =>
    this.db.transaction(async (tx) => {
      // The lock waits for a version being inserted with one of these hashes
      // (its foreign key holds the row), so the check below sees it.
      const locked = await tx
        .select({ hash: globalFiles.hashId, url: globalFiles.url })
        .from(globalFiles)
        .where(
          and(
            inArray(globalFiles.hashId, hashes),
            like(globalFiles.url, `${SKILL_ZIP_PREFIX}%`),
            lt(globalFiles.accessedAt, skillZipReservedSince()),
          ),
        )
        .orderBy(globalFiles.hashId)
        .for('update');
      if (locked.length === 0) return [];

      const used = await this.findUsed(
        tx,
        locked.map((row) => row.hash),
      );
      const unused = locked.filter((row) => !used.has(row.hash));
      if (unused.length === 0) return [];

      // Before the commit: once the row is gone another writer may upload the
      // same package again, and a later delete would take that upload.
      // An object storage kept needs its row, or nothing would name it again.
      const failed = new Set(await deleteObjects(unused.map((row) => row.url)));
      const released = unused.filter((row) => !failed.has(row.url)).map((row) => row.hash);
      if (released.length === 0) return [];
      await tx.delete(globalFiles).where(inArray(globalFiles.hashId, released));
      return released;
    });

  /** Every table with a foreign key to `global_files`. */
  private findUsed = async (tx: Transaction, hashes: string[]): Promise<Set<string | null>> => {
    const rows = await tx
      .select({ hash: agentSkillVersions.zipFileHash })
      .from(agentSkillVersions)
      .where(inArray(agentSkillVersions.zipFileHash, hashes))
      .union(
        tx
          .select({ hash: agentSkills.zipFileHash })
          .from(agentSkills)
          .where(inArray(agentSkills.zipFileHash, hashes)),
      )
      .union(tx.select({ hash: files.fileHash }).from(files).where(inArray(files.fileHash, hashes)))
      .union(
        tx
          .select({ hash: customEmojis.fileHash })
          .from(customEmojis)
          .where(inArray(customEmojis.fileHash, hashes)),
      );
    return new Set(rows.map((row) => row.hash));
  };
}
