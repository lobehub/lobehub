import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE,
  assertOutsideProtectedRoots,
  localSystemToolGuardedPaths,
} from './pathGuard';

describe('protected credential root pathGuard', () => {
  let tmpDir: string;
  let agentCredsRoot: string;
  let vaultFilesRoot: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'path-guard-test-'));
    agentCredsRoot = path.join(tmpDir, '.lobehub', 'agent-credentials');
    vaultFilesRoot = path.join(tmpDir, '.lobehub', 'vault-files');
    await mkdir(agentCredsRoot, { recursive: true });
    await mkdir(vaultFilesRoot, { recursive: true });
  });

  afterEach(async () => {
    await rm(tmpDir, { force: true, recursive: true });
  });

  it('blocks direct reads, traversal, and symlink reads into vault-files or agent-credentials', async () => {
    const secretFile = path.join(vaultFilesRoot, 'runs', 'op1', 'gcp', 'sa.json');
    await mkdir(path.dirname(secretFile), { recursive: true });
    await writeFile(secretFile, 'secret');

    const link = path.join(tmpDir, 'harmless-link.json');
    await symlink(secretFile, link);

    const roots = [agentCredsRoot, vaultFilesRoot];
    for (const candidate of [
      secretFile,
      vaultFilesRoot,
      path.join(tmpDir, 'subdir', '..', '.lobehub', 'vault-files', 'runs', 'op1', 'gcp', 'sa.json'),
      link,
      path.join(agentCredsRoot, 'claude-code', 'credential.json'),
    ]) {
      await expect(
        assertOutsideProtectedRoots(
          localSystemToolGuardedPaths('readLocalFile', { path: candidate }),
          roots,
        ),
      ).rejects.toThrow(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);
    }
  });

  it('blocks subtree moves/renames on parent directories containing vault-files while allowing ordinary sibling reads', async () => {
    const roots = [agentCredsRoot, vaultFilesRoot];
    const siblingFile = path.join(tmpDir, 'notes.txt');
    await writeFile(siblingFile, 'hello');

    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('readLocalFile', { path: siblingFile }),
        roots,
      ),
    ).resolves.toBeUndefined();

    // Listing parent dir is allowed, but moving/renaming parent dir would carry vault-files.
    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('listLocalFiles', { path: tmpDir }),
        roots,
      ),
    ).resolves.toBeUndefined();

    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('moveLocalFiles', {
          items: [{ newPath: path.join(tmpDir, 'moved'), oldPath: path.join(tmpDir, '.lobehub') }],
        }),
        roots,
      ),
    ).rejects.toThrow(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);

    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('grepContent', { path: vaultFilesRoot, pattern: 'key' }),
        roots,
      ),
    ).rejects.toThrow(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);

    // Effective search root via `cwd` alone must also be blocked.
    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('grepContent', { cwd: vaultFilesRoot, pattern: 'key' }),
        roots,
      ),
    ).rejects.toThrow(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);

    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('globLocalFiles', { cwd: vaultFilesRoot, pattern: '*' }),
        roots,
      ),
    ).rejects.toThrow(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);

    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('searchLocalFiles', { cwd: vaultFilesRoot, keywords: 'sa' }),
        roots,
      ),
    ).rejects.toThrow(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);

    // Recursive grep on parent directory `~/.lobehub` must also be blocked.
    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('grepContent', {
          path: path.join(tmpDir, '.lobehub'),
          pattern: 'secret',
        }),
        roots,
      ),
    ).rejects.toThrow(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);

    await expect(
      assertOutsideProtectedRoots(
        localSystemToolGuardedPaths('editLocalFile', {
          file_path: path.join(vaultFilesRoot, 'runs', 'op1', 'gcp', 'sa.json'),
        }),
        roots,
      ),
    ).rejects.toThrow(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);
  });
});
