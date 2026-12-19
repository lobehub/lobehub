import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { hiddenAutoRunError } from '../autoRun';
import type { WriteFileParams, WriteFileResult } from '../types';
import { verifyWrittenContent, withFileLock, writeFileAtomic } from './atomicWrite';
import { resolveAgainstCwd } from './expandTilde';

export async function writeLocalFile({
  path: rawPath,
  content,
  cwd,
  userInitiated,
}: WriteFileParams): Promise<WriteFileResult> {
  if (!rawPath) return { error: 'Path cannot be empty', success: false };
  if (content === undefined) return { error: 'Content cannot be empty', success: false };

  const filePath = resolveAgainstCwd(rawPath, cwd) ?? rawPath;

  // Shares the per-path queue with editLocalFile, so a write and an edit to the
  // same file in one batch cannot interleave.
  return withFileLock(filePath, async () => {
    try {
      // The guard stands in for an agent call's approval; the user's own save needs none.
      const autoRunError = userInitiated ? undefined : await hiddenAutoRunError(filePath, cwd);
      if (autoRunError) return { error: autoRunError, success: false };

      const dirname = path.dirname(filePath);
      await mkdir(dirname, { recursive: true });
      await writeFileAtomic(filePath, content);

      const writeError = await verifyWrittenContent(filePath, content);
      if (writeError) return { error: writeError, success: false };

      return { success: true };
    } catch (error) {
      return { error: `Failed to write file: ${(error as Error).message}`, success: false };
    }
  });
}
