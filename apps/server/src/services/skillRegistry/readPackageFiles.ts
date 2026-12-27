import type { SkillResourceMeta } from '@lobechat/types';
import { unzip } from 'fflate';
import { sha256 } from 'js-sha256';
import pMap from 'p-map';

/** Above this many files, a package is read from its zip and not file by file. */
export const MAX_FILES_READ_ONE_BY_ONE = 25;
/** Storage reads that run at once when files are read one by one. */
const STORAGE_READ_CONCURRENCY = 5;

interface ReadPackageFilesParams {
  /** Reads one stored object by content hash: a database query plus a storage read. */
  readByHash: (hash: string) => Promise<Uint8Array>;
  resources: Record<string, SkillResourceMeta>;
  /** The zip that holds all of `resources`. */
  zipFileHash?: string | null;
}

/**
 * Unpacks the entries that are among `metas`, by content hash. Going by hash
 * makes the folder an imported zip may wrap the skill in irrelevant, and an entry
 * that differs from the recorded file is never taken for it. Only entries of a
 * recorded size are inflated.
 */
const unpackByHash = async (
  zip: Uint8Array,
  metas: SkillResourceMeta[],
): Promise<Map<string, Uint8Array>> => {
  const sizes = new Set(metas.map((meta) => meta.size));
  const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(zip, { filter: (entry) => sizes.has(entry.originalSize) }, (error, data) =>
      error ? reject(error) : resolve(data),
    );
  });
  return new Map(Object.values(entries).map((data) => [sha256(data), data]));
};

/**
 * Reads the files of a skill package, by path. A package of more than
 * {@link MAX_FILES_READ_ONE_BY_ONE} files comes out of its zip in one read;
 * whatever the zip does not give is still read one by one.
 */
export const readPackageFiles = async ({
  readByHash,
  resources,
  zipFileHash,
}: ReadPackageFilesParams): Promise<{ data: Uint8Array; path: string }[]> => {
  const files = Object.entries(resources);
  const stored = files.map(([, meta]) => meta).filter((meta) => meta.content === undefined);

  let unpacked = new Map<string, Uint8Array>();
  if (zipFileHash && stored.length > MAX_FILES_READ_ONE_BY_ONE) {
    try {
      unpacked = await unpackByHash(await readByHash(zipFileHash), stored);
    } catch (error) {
      console.error('[SkillRegistry] Failed to read package %s from its zip:', zipFileHash, error);
    }
  }

  return pMap(
    files,
    async ([path, meta]) => ({
      data:
        meta.content !== undefined
          ? new TextEncoder().encode(meta.content)
          : (unpacked.get(meta.fileHash) ?? (await readByHash(meta.fileHash))),
      path,
    }),
    { concurrency: STORAGE_READ_CONCURRENCY },
  );
};
