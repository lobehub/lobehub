import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * The branch half of the creation receipt. `git worktree add -b` creates the
 * branch before it checks anything out, and a kill in between leaves the branch
 * with no worktree, so no admin dir to hold `ownerMarker`. Before such an add,
 * the request's owner token is written under the repo's common git dir for the
 * branch it is about to create; a retry may reuse a leftover branch only when
 * this receipt names its own token, never a same-named branch made by anyone
 * else. Removed once the add completes, when the worktree's own receipt takes
 * over.
 */
const RECEIPT_DIR = 'lobehub-pending-branches';

const receiptFile = async (dirPath: string, branch: string) => {
  const { stdout } = await execFileAsync('git', ['rev-parse', '--git-common-dir'], {
    cwd: dirPath,
    timeout: 15_000,
  });
  const name = createHash('sha256').update(branch).digest('hex').slice(0, 32);
  return path.join(path.resolve(dirPath, stdout.trim()), RECEIPT_DIR, name);
};

export const writePendingBranchReceipt = async (dirPath: string, branch: string, token: string) => {
  const file = await receiptFile(dirPath, branch);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, token);
};

export const readPendingBranchReceipt = async (
  dirPath: string,
  branch: string,
): Promise<string | undefined> => {
  try {
    return (await readFile(await receiptFile(dirPath, branch), 'utf8')).trim() || undefined;
  } catch {
    return undefined;
  }
};

export const removePendingBranchReceipt = async (dirPath: string, branch: string) => {
  await rm(await receiptFile(dirPath, branch), { force: true });
};
