import { readdir } from 'node:fs/promises';
import path from 'node:path';

const CONCURRENCY = 8;

// Settles every lane before rethrowing so callers' cleanup never races in-flight writes.
export const runPool = async <T>(
  items: T[],
  worker: (item: T) => Promise<void>,
  concurrency = CONCURRENCY,
) => {
  let next = 0;
  let failed = false;
  const lane = async () => {
    while (!failed && next < items.length) {
      try {
        await worker(items[next++]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, items.length) }, lane),
  );
  const rejected = results.find((result) => result.status === 'rejected');
  if (rejected) throw rejected.reason;
};

export const resolveInside = (root: string, relPath: string): string => {
  const target = path.join(root, relPath);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Tree path resolves outside target dir: ${relPath}`);
  }
  return target;
};

export const readDirNames = async (dir: string): Promise<string[]> => {
  try {
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
};
