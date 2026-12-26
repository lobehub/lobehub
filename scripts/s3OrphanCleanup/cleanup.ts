const HOUR = 60 * 60 * 1000;
const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export interface StoredObject {
  key: string;
  lastModified?: Date;
  size: number;
}

export interface ObjectPage {
  /** Set while the listing has more pages. */
  continuationToken?: string;
  objects: StoredObject[];
}

export interface S3OrphanCleanupDeps {
  /** Deletes the keys and returns the ones the storage refused. */
  deleteObjects: (keys: string[]) => Promise<string[]>;
  /** The keys among `keys` that a file, a global file or a live upload session still uses. */
  findReferencedKeys: (keys: string[]) => Promise<Set<string>>;
  /** Path suffixes of rows that still hold a full URL instead of a key, see {@link legacyKeySuffixes}. */
  legacyReferences: ReadonlySet<string>;
  listObjects: (prefix: string, continuationToken?: string) => Promise<ObjectPage>;
  report: (orphan: StoredObject) => void;
}

export interface S3OrphanCleanupRun {
  apply: boolean;
  /** `NEXT_PUBLIC_S3_FILE_PATH`, the directory uploads are written under. */
  filePath: string;
  minAgeHours: number;
  now: Date;
}

export interface S3OrphanCleanupSummary {
  deleted: number;
  failed: string[];
  orphanBytes: number;
  orphans: number;
  scanned: number;
}

const escapeRegExp = (value: string) => value.replaceAll(/[$()*+.?[\\\]^{|}]/g, '\\$&');

/**
 * Matches the keys the upload flow writes, `<filePath>/<hour>/<uuid>.<ext>`.
 * Every such object is registered as a file once uploaded, so one that no row
 * references is left over from a deletion. Objects other features write under
 * the same directory (generations, MCP output, device files) use other layouts
 * and are never matched.
 */
export const createUploadKeyMatcher = (filePath: string) => {
  const pattern = new RegExp(`^${escapeRegExp(filePath)}/\\d+/${UUID_PATTERN}\\.[^/]+$`);
  return (key: string) => pattern.test(key);
};

/**
 * Old rows can hold the full storage URL instead of the key. Every trailing
 * path of such a URL is collected, so a key is kept when any of them equals it,
 * whether the URL is virtual-hosted, path-style or behind a public domain.
 */
export const legacyKeySuffixes = (urls: Iterable<string>): Set<string> => {
  const suffixes = new Set<string>();

  for (const url of urls) {
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(url).pathname);
    } catch {
      continue;
    }

    const segments = pathname.split('/').filter(Boolean);
    for (let index = 0; index < segments.length; index++) {
      suffixes.add(segments.slice(index).join('/'));
    }
  }

  return suffixes;
};

/**
 * Lists the bucket under `filePath` page by page and reports every uploaded
 * object no row references any more; with `apply` it also deletes them. Only
 * objects older than `minAgeHours` are considered, so an upload whose file row
 * is still being written is never touched.
 */
export const runS3OrphanCleanup = async (
  deps: S3OrphanCleanupDeps,
  run: S3OrphanCleanupRun,
): Promise<S3OrphanCleanupSummary> => {
  const isUploadKey = createUploadKeyMatcher(run.filePath);
  const cutoff = run.now.getTime() - run.minAgeHours * HOUR;
  const summary: S3OrphanCleanupSummary = {
    deleted: 0,
    failed: [],
    orphanBytes: 0,
    orphans: 0,
    scanned: 0,
  };

  let continuationToken: string | undefined;
  do {
    const page = await deps.listObjects(`${run.filePath}/`, continuationToken);
    summary.scanned += page.objects.length;

    const candidates = page.objects.filter(
      (object) =>
        isUploadKey(object.key) &&
        object.lastModified !== undefined &&
        object.lastModified.getTime() <= cutoff &&
        !deps.legacyReferences.has(object.key),
    );

    if (candidates.length > 0) {
      const referenced = await deps.findReferencedKeys(candidates.map((object) => object.key));
      const orphans = candidates.filter((object) => !referenced.has(object.key));

      for (const orphan of orphans) {
        deps.report(orphan);
        summary.orphans += 1;
        summary.orphanBytes += orphan.size;
      }

      if (run.apply && orphans.length > 0) {
        const failed = await deps.deleteObjects(orphans.map((object) => object.key));
        summary.failed.push(...failed);
        summary.deleted += orphans.length - failed.length;
      }
    }

    continuationToken = page.continuationToken;
  } while (continuationToken);

  return summary;
};
