import { createHash } from 'node:crypto';

import type { SkillResourceMeta } from '@lobechat/types';
import { unzip } from 'fflate';

/** Above this many files, a package is read from its zip and not file by file. */
export const MAX_FILES_READ_ONE_BY_ONE = 25;
/** Storage reads that run at once when files are read one by one. */
export const PACKAGE_READ_CONCURRENCY = 16;

interface PackageReaderParams {
  /** The files that are going to be read. */
  files: SkillResourceMeta[];
  /** Resolves many content hashes to their storage keys in one query. */
  findUrlsByHashes?: (hashes: string[]) => Promise<Map<string, string>>;
  /** Reads one stored object by content hash: a database query plus a storage read. */
  readByHash: (hash: string) => Promise<Uint8Array>;
  /** Reads one stored object directly from its resolved storage key. */
  readByUrl?: (url: string) => Promise<Uint8Array>;
  /** The zip that holds the files. */
  zipFileHash?: string | null;
}

/**
 * Unpacks the entries that are among `files`, by content hash. Going by hash
 * makes the folder an imported zip may wrap the skill in irrelevant, and an entry
 * that differs from the recorded file is never taken for it. Only entries of a
 * recorded size are inflated.
 */
const unpackByHash = async (
  zip: Uint8Array,
  files: SkillResourceMeta[],
): Promise<Map<string, Uint8Array>> => {
  const sizes = new Set(files.map((file) => file.size));
  const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
    unzip(zip, { filter: (entry) => sizes.has(entry.originalSize) }, (error, data) =>
      error ? reject(error) : resolve(data),
    );
  });
  return new Map(
    Object.values(entries).map((data) => [createHash('sha256').update(data).digest('hex'), data]),
  );
};

/**
 * Prepares reading many files of one skill package. More than
 * {@link MAX_FILES_READ_ONE_BY_ONE} files come out of the package's zip in one
 * read when a zip is present; whatever is not read from the zip resolves its
 * storage keys in one batched query (when provided) and reads concurrently.
 *
 * Returns:
 * - A function that reads one of `files`; it rejects when storage has no such file.
 */
export const createPackageReader = async ({
  files,
  findUrlsByHashes,
  readByHash,
  readByUrl,
  zipFileHash,
}: PackageReaderParams): Promise<(file: SkillResourceMeta) => Promise<Uint8Array>> => {
  const stored = files.filter((file) => file.content === undefined);

  let unpacked = new Map<string, Uint8Array>();
  if (zipFileHash && stored.length > MAX_FILES_READ_ONE_BY_ONE) {
    try {
      unpacked = await unpackByHash(await readByHash(zipFileHash), stored);
    } catch (error) {
      console.error('[SkillPackage] Failed to read package %s from its zip:', zipFileHash, error);
    }
  }

  let urlsByHash = new Map<string, string>();
  if (findUrlsByHashes && readByUrl) {
    const missingHashes = stored.map((file) => file.fileHash).filter((hash) => !unpacked.has(hash));
    if (missingHashes.length > 0) {
      urlsByHash = await findUrlsByHashes(missingHashes);
    }
  }

  return async ({ content, fileHash }) => {
    if (content !== undefined) return new TextEncoder().encode(content);
    const fromZip = unpacked.get(fileHash);
    if (fromZip) return fromZip;
    const url = urlsByHash.get(fileHash);
    if (url && readByUrl) return readByUrl(url);
    return readByHash(fileHash);
  };
};
