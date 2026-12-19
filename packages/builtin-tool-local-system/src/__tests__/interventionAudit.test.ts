import { describe, expect, it, vi } from 'vitest';

import {
  createPathScopeAudit,
  createWritePathScopeAudit,
  pathScopeAudit,
  writePathScopeAudit,
} from '../interventionAudit';
import { LocalSystemManifest } from '../manifest';
import { WRITE_PATH_SCOPE_AUDIT } from '../types';

describe('pathScopeAudit', () => {
  const metadata = { workingDirectory: '/Users/me/project' };

  describe('no intervention needed', () => {
    it('should return false when no working directory in metadata', async () => {
      await expect(pathScopeAudit({ path: '/anywhere' })).resolves.toBe(false);
      await expect(pathScopeAudit({ path: '/anywhere' }, {})).resolves.toBe(false);
    });

    it('should return false when path is within working directory', async () => {
      await expect(
        pathScopeAudit({ path: '/Users/me/project/src/index.ts' }, metadata),
      ).resolves.toBe(false);
    });

    it('should return false when relative path resolves within working directory', async () => {
      await expect(pathScopeAudit({ path: 'src/index.ts' }, metadata)).resolves.toBe(false);
    });

    it('should return false when relative directory resolves within working directory', async () => {
      await expect(pathScopeAudit({ directory: 'src' }, metadata)).resolves.toBe(false);
    });

    it('should resolve relative paths against tool scope when provided', async () => {
      await expect(
        pathScopeAudit(
          { scope: 'packages', path: 'a.ts' },
          { workingDirectory: '/Users/me/project' },
        ),
      ).resolves.toBe(false);
    });

    it('should return false when path equals working directory', async () => {
      await expect(pathScopeAudit({ path: '/Users/me/project' }, metadata)).resolves.toBe(false);
    });

    it('should return false for empty tool args', async () => {
      await expect(pathScopeAudit({}, metadata)).resolves.toBe(false);
    });
  });

  describe('intervention required', () => {
    it('should return true when path is outside working directory', async () => {
      await expect(
        pathScopeAudit({ path: '/Users/me/other-project/file.ts' }, metadata),
      ).resolves.toBe(true);
    });

    it('should return true when relative path traversal escapes working directory', async () => {
      await expect(pathScopeAudit({ path: '../other-project/file.ts' }, metadata)).resolves.toBe(
        true,
      );
    });

    it('should return true when file_path is outside working directory', async () => {
      await expect(pathScopeAudit({ file_path: '/home/other/secret.txt' }, metadata)).resolves.toBe(
        true,
      );
    });

    it('should return true when directory is outside working directory', async () => {
      await expect(pathScopeAudit({ directory: '/etc' }, metadata)).resolves.toBe(true);
    });

    it('should return true when scope is outside working directory', async () => {
      await expect(pathScopeAudit({ scope: '/Users/me/other-project' }, metadata)).resolves.toBe(
        true,
      );
    });

    it('should return true when pattern is an absolute glob outside working directory', async () => {
      await expect(pathScopeAudit({ pattern: '/Users/me/other/**/*.ts' }, metadata)).resolves.toBe(
        true,
      );
    });

    it('should return false when pattern is within working directory', async () => {
      await expect(
        pathScopeAudit({ pattern: '/Users/me/project/src/**/*.ts' }, metadata),
      ).resolves.toBe(false);
    });

    it('should ignore relative glob patterns (not a path)', async () => {
      await expect(pathScopeAudit({ pattern: '**/*.ts' }, metadata)).resolves.toBe(false);
      await expect(pathScopeAudit({ pattern: 'src/**/*.tsx' }, metadata)).resolves.toBe(false);
    });

    it('should ignore regex patterns from grepContent', async () => {
      await expect(pathScopeAudit({ pattern: 'TODO|FIXME' }, metadata)).resolves.toBe(false);
      await expect(pathScopeAudit({ pattern: 'function\\s+\\w+' }, metadata)).resolves.toBe(false);
      await expect(pathScopeAudit({ pattern: '^import .* from' }, metadata)).resolves.toBe(false);
    });

    it('should return true when any path in items is outside working directory', async () => {
      await expect(
        pathScopeAudit(
          {
            items: [{ oldPath: '/Users/me/project/a.ts', newPath: '/Users/me/other/b.ts' }],
          },
          metadata,
        ),
      ).resolves.toBe(true);
    });
  });

  describe('items array handling', () => {
    it('should return false when all items paths are within working directory', async () => {
      await expect(
        pathScopeAudit(
          {
            items: [
              { oldPath: '/Users/me/project/a.ts', newPath: '/Users/me/project/b.ts' },
              { oldPath: '/Users/me/project/c.ts', newPath: '/Users/me/project/d.ts' },
            ],
          },
          metadata,
        ),
      ).resolves.toBe(false);
    });

    it('should handle items with only oldPath', async () => {
      await expect(
        pathScopeAudit({ items: [{ oldPath: '/outside/path.ts' }] }, metadata),
      ).resolves.toBe(true);
    });

    it('should handle items with only newPath', async () => {
      await expect(
        pathScopeAudit({ items: [{ newPath: '/outside/path.ts' }] }, metadata),
      ).resolves.toBe(true);
    });
  });

  describe('mixed parameters', () => {
    it('should return true if any parameter is outside, even if others are inside', async () => {
      await expect(
        pathScopeAudit({ path: '/Users/me/project/file.ts', scope: '/Users/me/other' }, metadata),
      ).resolves.toBe(true);
    });

    it('should return false when all parameters are within working directory', async () => {
      await expect(
        pathScopeAudit(
          { path: '/Users/me/project/src/file.ts', scope: '/Users/me/project' },
          metadata,
        ),
      ).resolves.toBe(false);
    });
  });

  describe('safe path exclusions', () => {
    it('should require intervention for safe-path candidates when no resolver is configured', async () => {
      await expect(pathScopeAudit({ path: '/tmp/test-file.ts' }, metadata)).resolves.toBe(true);
      await expect(pathScopeAudit({ file_path: '/tmp/secret.txt' }, metadata)).resolves.toBe(true);
      await expect(pathScopeAudit({ directory: '/tmp' }, metadata)).resolves.toBe(true);
      await expect(pathScopeAudit({ path: '/tmp/subdir/file.ts' }, metadata)).resolves.toBe(true);
    });

    it('should skip intervention when an injected resolver confirms all safe paths', async () => {
      const safePathAudit = createPathScopeAudit({
        areAllPathsSafe: async () => true,
      });

      await expect(safePathAudit({ path: '/tmp/test-file.ts' }, metadata)).resolves.toBe(false);
      await expect(safePathAudit({ path: '/var/tmp/output.log' }, metadata)).resolves.toBe(false);
      await expect(
        safePathAudit(
          {
            items: [{ oldPath: '/tmp/a.ts', newPath: '/tmp/b.ts' }],
          },
          metadata,
        ),
      ).resolves.toBe(false);
    });

    it('should still require intervention when mixing safe and unsafe paths', async () => {
      const safePathAudit = createPathScopeAudit({
        areAllPathsSafe: async () => true,
      });

      await expect(
        safePathAudit(
          {
            items: [{ oldPath: '/tmp/a.ts', newPath: '/Users/me/other/b.ts' }],
          },
          metadata,
        ),
      ).resolves.toBe(true);
    });
  });

  describe('path traversal prevention', () => {
    it('should catch path traversal that escapes working directory', async () => {
      await expect(
        pathScopeAudit({ path: '/Users/me/project/../other/file.ts' }, metadata),
      ).resolves.toBe(true);
    });

    it('should allow path traversal that stays within working directory', async () => {
      await expect(
        pathScopeAudit({ path: '/Users/me/project/src/../lib/file.ts' }, metadata),
      ).resolves.toBe(false);
    });
  });

  describe('home directory shorthand', () => {
    it.each([
      ['path', '~/.ssh/id_rsa'],
      ['path', '~'],
      ['path', '~/../other-user/.bashrc'],
      ['path', '~\\AppData\\secret.txt'],
      ['file_path', '~/.zshrc'],
      ['directory', '~/Documents'],
    ])('should require intervention for %s=%s', async (field, value) => {
      await expect(pathScopeAudit({ [field]: value }, metadata)).resolves.toBe(true);
    });

    it('should require intervention for a home-relative scope', async () => {
      await expect(pathScopeAudit({ path: 'a.ts', scope: '~/.config' }, metadata)).resolves.toBe(
        true,
      );
    });

    it('should require intervention for home-relative move targets', async () => {
      await expect(
        pathScopeAudit(
          { items: [{ newPath: '~/.ssh/authorized_keys', oldPath: 'src/key.pub' }] },
          metadata,
        ),
      ).resolves.toBe(true);
    });

    it('should not consult the safe-path check for home-relative paths', async () => {
      const areAllPathsSafe = vi.fn().mockResolvedValue(true);
      const audit = createPathScopeAudit({ areAllPathsSafe });

      await expect(audit({ path: '~/../../tmp/out' }, metadata)).resolves.toBe(true);
      expect(areAllPathsSafe).not.toHaveBeenCalled();
    });

    it('should keep treating a "~"-prefixed name without a separator as relative', async () => {
      await expect(pathScopeAudit({ path: '~backup/file.ts' }, metadata)).resolves.toBe(false);
    });
  });
});

describe('writePathScopeAudit', () => {
  // Symlinked targets are refused by the file tools themselves (local-file-shell).
  const metadata = { workingDirectory: '/Users/me/project' };

  it('is the audit of every API that changes files', () => {
    const auditType = (name: string) =>
      (
        LocalSystemManifest.api.find((api) => api.name === name)?.humanIntervention as {
          dynamic?: { type?: string };
        }
      )?.dynamic?.type;

    expect(auditType('writeFile')).toBe(WRITE_PATH_SCOPE_AUDIT);
    expect(auditType('editFile')).toBe(WRITE_PATH_SCOPE_AUDIT);
    expect(auditType('moveFiles')).toBe(WRITE_PATH_SCOPE_AUDIT);
    expect(auditType('readFile')).toBe('pathScopeAudit');
  });

  it('does not ask for ordinary files inside the working directory', async () => {
    await expect(writePathScopeAudit({ path: 'src/index.ts' }, metadata)).resolves.toBe(false);
    await expect(
      writePathScopeAudit({ file_path: '/Users/me/project/README.md' }, metadata),
    ).resolves.toBe(false);
    await expect(
      writePathScopeAudit({ path: '/Users/me/project/src/git/hooks.ts' }, metadata),
    ).resolves.toBe(false);
  });

  it('still asks for files outside the working directory', async () => {
    await expect(writePathScopeAudit({ path: '/Users/me/other/file.ts' }, metadata)).resolves.toBe(
      true,
    );
  });

  it('asks before writing git hooks and config inside the working directory', async () => {
    await expect(writePathScopeAudit({ path: '.git/hooks/pre-commit' }, metadata)).resolves.toBe(
      true,
    );
    await expect(
      writePathScopeAudit({ path: '/Users/me/project/.git/config' }, metadata),
    ).resolves.toBe(true);
    await expect(writePathScopeAudit({ path: '.git' }, metadata)).resolves.toBe(true);
    await expect(
      writePathScopeAudit({ path: 'packages/app/.husky/pre-push' }, metadata),
    ).resolves.toBe(true);
  });

  it('asks before editing files that package managers and tools run', async () => {
    await expect(writePathScopeAudit({ path: 'package.json' }, metadata)).resolves.toBe(true);
    await expect(
      writePathScopeAudit({ file_path: 'apps/web/package.json' }, metadata),
    ).resolves.toBe(true);
    await expect(writePathScopeAudit({ path: '.npmrc' }, metadata)).resolves.toBe(true);
    await expect(writePathScopeAudit({ path: '.envrc' }, metadata)).resolves.toBe(true);
    await expect(writePathScopeAudit({ path: '.github/workflows/ci.yml' }, metadata)).resolves.toBe(
      true,
    );
    await expect(writePathScopeAudit({ path: '.vscode/tasks.json' }, metadata)).resolves.toBe(true);
    await expect(writePathScopeAudit({ path: 'build.rs' }, metadata)).resolves.toBe(true);
  });

  it('matches regardless of case, separators and traversal', async () => {
    await expect(writePathScopeAudit({ path: '.GIT/hooks/post-checkout' }, metadata)).resolves.toBe(
      true,
    );
    await expect(
      writePathScopeAudit({ path: 'src/../.git/hooks/pre-commit' }, metadata),
    ).resolves.toBe(true);
    await expect(
      writePathScopeAudit(
        { path: 'C:\\work\\project\\.git\\hooks\\pre-commit' },
        { workingDirectory: 'C:\\work\\project' },
      ),
    ).resolves.toBe(true);
  });

  it('resolves relative paths against the tool scope', async () => {
    await expect(
      writePathScopeAudit({ path: 'hooks/pre-commit', scope: '.git' }, metadata),
    ).resolves.toBe(true);
  });

  it('asks when a move lands in a protected location', async () => {
    await expect(
      writePathScopeAudit(
        { items: [{ newPath: '.git/hooks/pre-commit', oldPath: 'notes/hook.sh' }] },
        metadata,
      ),
    ).resolves.toBe(true);
  });

  it('asks even without a working directory', async () => {
    await expect(writePathScopeAudit({ path: '/repo/.git/hooks/pre-commit' })).resolves.toBe(true);
    await expect(writePathScopeAudit({ path: '/repo/src/index.ts' })).resolves.toBe(false);
  });

  it('only checks the part of the path below the working directory', async () => {
    await expect(
      writePathScopeAudit(
        { path: '/Users/me/.vscode/extensions/my-ext/src/index.ts' },
        { workingDirectory: '/Users/me/.vscode/extensions/my-ext' },
      ),
    ).resolves.toBe(false);
  });

  it('is not lifted by the safe-path resolver', async () => {
    const audit = createWritePathScopeAudit({ areAllPathsSafe: async () => true });

    await expect(audit({ path: '/tmp/repo/.git/hooks/pre-commit' }, metadata)).resolves.toBe(true);
    await expect(audit({ path: '/tmp/notes.txt' }, metadata)).resolves.toBe(false);
  });
});
