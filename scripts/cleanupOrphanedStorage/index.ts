/**
 * One-off cleanup of `files` rows (and their stored objects) that the storage
 * leaks of lobehub/lobehub#23571 left behind: rows the user can no longer see or
 * delete, that nothing live references, yet still count toward storage usage.
 *
 * Categories (see `OrphanedStorageRepository` for the exact checks):
 * - generation    generated media whose generation went with its batch / topic
 * - agentDocument agent-document uploads whose document or every binding is gone
 *                 (bindings still in the agent-document bin are kept; the
 *                 retention sweep owns them)
 * - agentShare    uploads visitors made through a share that no longer exists
 * - toolResult    tool-result images no tool call, Work, attachment or document shows
 * - meeting       meeting recordings no meeting points at (never attached, or replaced)
 *
 * A file any live row references is never deleted, and neither is one created
 * in the last `--min-age-hours` (an upload still being attached). Files whose
 * reference check is ambiguous are left alone and reported as `ambiguous`.
 *
 * Dry run by default: prints files and bytes per category, overall and per
 * user. `--execute` deletes. Each batch re-checks every reference under a row
 * lock in its own transaction (one per owner), so an interrupted run can be
 * re-run safely and a finished one re-runs as a no-op. Stored objects are
 * removed only after that transaction commits, only when no remaining `files`
 * row or custom emoji uses the hash or key, and only when `REMOVE_GLOBAL_FILE`
 * allows it (`DISABLE_REMOVE_GLOBAL_FILE=0` keeps every object). `global_files`
 * rows go exactly as `FileModel.deleteMany` removes them.
 *
 * Environment: `DATABASE_URL`, plus the server's S3 variables (`S3_ENDPOINT`,
 * `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, …) and
 * `DISABLE_REMOVE_GLOBAL_FILE` exactly as the deployed server has them.
 *
 * Recommended order:
 *   1. Dry run and review every category, especially `ambiguous`:
 *        bunx tsx scripts/cleanupOrphanedStorage/index.ts
 *   2. Execute for one user first, then compare their usage before and after:
 *        bunx tsx scripts/cleanupOrphanedStorage/index.ts --execute --user <userId>
 *   3. Execute for everyone:
 *        bunx tsx scripts/cleanupOrphanedStorage/index.ts --execute
 *
 * Options: `--user <id>`, `--batch-size=<1-1000>` (default 200),
 * `--min-age-hours=<n>` (default 24).
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { FileS3 } from '../../apps/server/src/modules/S3';
import { serverDBEnv } from '../../packages/app-config/src/db';
import {
  ORPHAN_CATEGORIES,
  OrphanedStorageRepository,
  type OrphanTally,
} from '../../packages/database/src/repositories/orphanedStorage';
import * as schema from '../../packages/database/src/schemas';
import type { LobeChatDatabase } from '../../packages/database/src/type';

export interface CleanupOptions {
  batchSize: number;
  createdBefore: Date;
  execute: boolean;
  removeGlobalFile: boolean;
  userId?: string;
}

export interface CleanupResult {
  /** Rows deleted per category and user (empty on a dry run). */
  deleted: OrphanTally[];
  /** Stored objects that could not be removed after their rows were deleted. */
  failedObjectKeys: string[];
  /** What the scan found before deleting anything. */
  found: OrphanTally[];
}

/** The part of object storage the cleanup uses. */
export interface ObjectStore {
  deleteFiles: (keys: string[]) => Promise<unknown>;
}

const addTally = (
  tallies: Map<string, OrphanTally>,
  entry: Omit<OrphanTally, 'bytes' | 'files'>,
  bytes: number,
) => {
  const key = `${entry.category}\u0000${entry.userId}`;
  const tally = tallies.get(key) ?? { ...entry, bytes: 0, files: 0 };
  tally.bytes += bytes;
  tally.files += 1;
  tallies.set(key, tally);
};

export const cleanupOrphanedStorage = async (
  db: LobeChatDatabase,
  objectStore: ObjectStore,
  options: CleanupOptions,
  log: (line: object) => void = () => {},
): Promise<CleanupResult> => {
  const repo = new OrphanedStorageRepository(db);
  const scan = { createdBefore: options.createdBefore, userId: options.userId };
  const found = await repo.tally(scan);
  const result: CleanupResult = { deleted: [], failedObjectKeys: [], found };
  if (!options.execute) return result;

  const deleted = new Map<string, OrphanTally>();
  for (const category of ORPHAN_CATEGORIES) {
    let afterId: string | undefined;
    for (;;) {
      const batch = await repo.findOrphans(category, {
        ...scan,
        afterId,
        limit: options.batchSize,
      });
      if (batch.length === 0) break;
      afterId = batch.at(-1)!.id;

      const outcome = await repo.deleteOrphans(category, batch, {
        ...scan,
        removeGlobalFile: options.removeGlobalFile,
      });
      for (const file of outcome.deleted) {
        addTally(deleted, { category, status: 'orphan', userId: file.userId }, file.size);
      }

      // The rows are committed; only now may their objects go.
      const keys = outcome.released.map((file) => file.url);
      if (keys.length > 0) {
        try {
          await objectStore.deleteFiles(keys);
        } catch (error) {
          result.failedObjectKeys.push(...keys);
          log({ category, error: (error as Error).message, failedObjectKeys: keys });
        }
      }
      log({ afterId, category, deletedFiles: outcome.deleted.length, removedObjects: keys.length });
    }
  }

  result.deleted = [...deleted.values()];
  return result;
};

const formatBytes = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(2)} MB`
      : `${(bytes / 1024).toFixed(1)} KB`;

const printTallies = (title: string, tallies: OrphanTally[]) => {
  console.log(`\n${title}`);
  const overall = new Map<string, { bytes: number; files: number }>();
  for (const tally of tallies) {
    const key = `${tally.category} ${tally.status}`;
    const row = overall.get(key) ?? { bytes: 0, files: 0 };
    row.bytes += tally.bytes;
    row.files += tally.files;
    overall.set(key, row);
  }
  // Fixed column order in both tables: category, status, (user,) files, size, exact bytes.
  console.table(
    [...overall].map(([key, row]) => {
      const [category, status] = key.split(' ');
      return { category, status, files: row.files, size: formatBytes(row.bytes), bytes: row.bytes };
    }),
  );
  console.log('Per user:');
  console.table(
    [...tallies]
      .sort((a, b) => b.bytes - a.bytes)
      .map((tally) => ({
        category: tally.category,
        status: tally.status,
        userId: tally.userId,
        files: tally.files,
        size: formatBytes(tally.bytes),
        bytes: tally.bytes,
      })),
  );
};

const parseArgs = (argv: string[]) => {
  const valueOf = (name: string) => {
    const inline = argv.find((arg) => arg.startsWith(`--${name}=`));
    if (inline) return inline.slice(name.length + 3);
    const index = argv.indexOf(`--${name}`);
    return index === -1 ? undefined : argv[index + 1];
  };
  const intOf = (name: string, fallback: number, min: number, max: number) => {
    const raw = valueOf(name);
    const value = raw === undefined ? fallback : Number.parseInt(raw, 10);
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(`--${name} must be an integer between ${min} and ${max}`);
    return value;
  };

  return {
    batchSize: intOf('batch-size', 200, 1, 1000),
    execute: argv.includes('--execute'),
    minAgeHours: intOf('min-age-hours', 24, 1, 24 * 365),
    userId: valueOf('user'),
  };
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required');

  const options: CleanupOptions = {
    batchSize: args.batchSize,
    createdBefore: new Date(Date.now() - args.minAgeHours * 60 * 60 * 1000),
    execute: args.execute,
    // Unset means on, as for every server caller (`FileModel.deleteMany` defaults to true).
    removeGlobalFile: serverDBEnv.REMOVE_GLOBAL_FILE ?? true,
    userId: args.userId,
  };
  console.log(
    JSON.stringify({
      createdBefore: options.createdBefore.toISOString(),
      execute: options.execute,
      removeGlobalFile: options.removeGlobalFile,
      user: options.userId ?? 'all',
    }),
  );

  const pool = new pg.Pool({ connectionString });
  try {
    const db = drizzle(pool, { schema }) as unknown as LobeChatDatabase;
    const result = await cleanupOrphanedStorage(db, new FileS3(), options, (line) =>
      console.log(JSON.stringify(line)),
    );

    printTallies(
      options.execute ? 'Found before deleting' : 'Dry run — nothing deleted',
      result.found,
    );
    if (options.execute) {
      printTallies('Deleted', result.deleted);
      if (result.failedObjectKeys.length > 0) {
        console.error(
          `\n${result.failedObjectKeys.length} stored objects could not be removed after their rows were deleted; remove them by key:`,
        );
        for (const key of result.failedObjectKeys) console.error(key);
        process.exitCode = 1;
      }
    }
  } finally {
    await pool.end();
  }
};

// Only when run as a script, so the test can import the cleanup loop.
if (process.argv[1]?.includes('cleanupOrphanedStorage')) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
