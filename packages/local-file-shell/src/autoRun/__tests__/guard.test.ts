import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { editLocalFile } from '../../file/edit';
import { moveLocalFiles } from '../../file/move';
import { writeLocalFile } from '../../file/write';
import { isAutoRunPath } from '../paths';

describe('isAutoRunPath', () => {
  it('matches protected folders and files with either separator and any case', () => {
    expect(isAutoRunPath('/repo/.git/hooks/pre-commit')).toBe(true);
    expect(isAutoRunPath('C:\\repo\\.GIT\\config')).toBe(true);
    expect(isAutoRunPath('apps/web/package.json')).toBe(true);
    expect(isAutoRunPath('.vscode/tasks.json')).toBe(true);
    expect(isAutoRunPath('/repo/.github/workflows/ci.yml')).toBe(true);
    expect(isAutoRunPath('.github/actions/setup/action.yml')).toBe(true);
    expect(isAutoRunPath('/repo/.gitlab-ci.yml')).toBe(true);
    expect(isAutoRunPath('/repo/Jenkinsfile')).toBe(true);
    expect(isAutoRunPath('/repo/.circleci/config.yml')).toBe(true);
    expect(isAutoRunPath('/repo/build.rs')).toBe(true);
    expect(isAutoRunPath('crates/core/build.rs')).toBe(true);
  });

  it('leaves ordinary paths alone', () => {
    expect(isAutoRunPath('/repo/src/git/hooks.ts')).toBe(false);
    expect(isAutoRunPath('/repo/package.json.bak')).toBe(false);
    expect(isAutoRunPath('/repo/.github/CODEOWNERS')).toBe(false);
    expect(isAutoRunPath('/repo/docs/workflows/ci.md')).toBe(false);
    expect(isAutoRunPath('/repo/src/build.rs.md')).toBe(false);
    expect(isAutoRunPath('')).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('auto-run guard in file tools', () => {
  let root: string;
  let hook: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'auto-run-guard-'));
    await mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
    hook = path.join(root, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\nexit 0\n');
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it('refuses a write through a symlinked file that points at a git hook', async () => {
    await symlink(hook, path.join(root, 'notes.txt'));

    const result = await writeLocalFile({ content: 'echo hi', cwd: root, path: 'notes.txt' });

    expect(result.success).toBe(false);
    expect(result.error).toContain(hook);
    expect(await readFile(hook, 'utf8')).toBe('#!/bin/sh\nexit 0\n');
  });

  it('refuses a new file under a symlinked directory that points into .git', async () => {
    await symlink(path.join(root, '.git', 'hooks'), path.join(root, 'scripts'));

    const result = await writeLocalFile({
      content: 'echo hi',
      cwd: root,
      path: 'scripts/post-merge',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain(path.join('.git', 'hooks', 'post-merge'));
  });

  it('refuses an edit through a symlink', async () => {
    await symlink(hook, path.join(root, 'notes.txt'));

    const result = await editLocalFile({
      cwd: root,
      file_path: 'notes.txt',
      new_string: 'exit 1',
      old_string: 'exit 0',
    });

    expect(result.success).toBe(false);
    expect(await readFile(hook, 'utf8')).toBe('#!/bin/sh\nexit 0\n');
  });

  it('writes a protected path named directly (the approval audit asked about it)', async () => {
    const result = await writeLocalFile({ content: 'echo hi\n', path: hook });

    expect(result.success).toBe(true);
    expect(await readFile(hook, 'utf8')).toBe('echo hi\n');
  });

  it('writes through a symlink to an ordinary file', async () => {
    const target = path.join(root, 'real.txt');
    await writeFile(target, 'a');
    await symlink(target, path.join(root, 'alias.txt'));

    const result = await writeLocalFile({ content: 'b', cwd: root, path: 'alias.txt' });

    expect(result.success).toBe(true);
    expect(await readFile(target, 'utf8')).toBe('b');
  });

  it('refuses to move a directory that carries a package.json', async () => {
    await mkdir(path.join(root, 'incoming', 'pkg'), { recursive: true });
    await writeFile(path.join(root, 'incoming', 'pkg', 'package.json'), '{}');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'packages/pkg', oldPath: 'incoming' }],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('pkg/package.json');
  });

  it('moves a directory whose only protected entries are dependencies', async () => {
    await mkdir(path.join(root, 'lib', 'node_modules', 'dep'), { recursive: true });
    await writeFile(path.join(root, 'lib', 'node_modules', 'dep', 'package.json'), '{}');
    await writeFile(path.join(root, 'lib', 'index.ts'), '');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'src/lib', oldPath: 'lib' }],
    });

    expect(result.success).toBe(true);
  });

  // Root reads every folder regardless of its mode, so the case cannot arise.
  it.skipIf(process.getuid?.() === 0)(
    'refuses to move a directory it cannot fully scan',
    async () => {
      const locked = path.join(root, 'incoming', 'locked');
      await mkdir(locked, { recursive: true });
      await writeFile(path.join(locked, 'package.json'), '{}');
      // Traversable but not listable: the package.json is reachable, not visible.
      await chmod(locked, 0o311);

      try {
        const [result] = await moveLocalFiles({
          cwd: root,
          items: [{ newPath: 'packages/incoming', oldPath: 'incoming' }],
        });

        expect(result.success).toBe(false);
        expect(result.error).toContain('Could not check everything inside');
      } finally {
        await chmod(locked, 0o755);
      }
    },
  );

  it('refuses to move a hook out through a symlinked parent', async () => {
    await symlink(path.join(root, '.git', 'hooks'), path.join(root, 'scripts'));

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'notes/pre-commit', oldPath: 'scripts/pre-commit' }],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain(hook);
    expect(await readFile(hook, 'utf8')).toBe('#!/bin/sh\nexit 0\n');
  });

  it('moves a symlink itself even when it points at a hook', async () => {
    await symlink(hook, path.join(root, 'alias'));

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'renamed-alias', oldPath: 'alias' }],
    });

    expect(result.success).toBe(true);
  });

  it('lets the user move a package directory themselves', async () => {
    await mkdir(path.join(root, 'incoming', 'pkg'), { recursive: true });
    await writeFile(path.join(root, 'incoming', 'pkg', 'package.json'), '{}');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'packages/pkg', oldPath: 'incoming' }],
      userInitiated: true,
    });

    expect(result.success).toBe(true);
  });

  it('refuses to move a directory that carries a CI workflow', async () => {
    await mkdir(path.join(root, 'vendor', '.github', 'workflows'), { recursive: true });
    await writeFile(path.join(root, 'vendor', '.github', 'workflows', 'ci.yml'), '');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'lib', oldPath: 'vendor' }],
    });

    expect(result.success).toBe(false);
  });

  it('moves the dependency tree itself without scanning it', async () => {
    await mkdir(path.join(root, 'node_modules', 'dep'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'dep', 'package.json'), '{}');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'node_modules.bak', oldPath: 'node_modules' }],
    });

    expect(result.success).toBe(true);
  });

  it('still checks a single package moved out of the dependency tree', async () => {
    await mkdir(path.join(root, 'node_modules', 'dep'), { recursive: true });
    await writeFile(path.join(root, 'node_modules', 'dep', 'package.json'), '{}');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'packages/dep', oldPath: 'node_modules/dep' }],
    });

    expect(result.success).toBe(false);
  });

  it('moves ordinary files and directories', async () => {
    await mkdir(path.join(root, 'docs'));
    await writeFile(path.join(root, 'docs', 'a.md'), '');

    const results = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'guide', oldPath: 'docs' }],
    });

    expect(results.every((item) => item.success)).toBe(true);
  });

  it('refuses to rename a directory holding workflows to .github', async () => {
    await mkdir(path.join(root, 'ci', 'workflows'), { recursive: true });
    await writeFile(path.join(root, 'ci', 'workflows', 'build.yml'), 'on: push');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: '.github', oldPath: 'ci' }],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('workflows');
  });

  it('refuses to rename an existing .github directory that holds workflows', async () => {
    await mkdir(path.join(root, '.github', 'workflows'), { recursive: true });
    await writeFile(path.join(root, '.github', 'workflows', 'ci.yml'), 'on: push');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'ci-old', oldPath: '.github' }],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('workflows');
  });

  it('renames a .github directory that holds no workflows or actions', async () => {
    await mkdir(path.join(root, '.github'));
    await writeFile(path.join(root, '.github', 'CODEOWNERS'), '* @team');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'github-meta', oldPath: '.github' }],
    });

    expect(result.success).toBe(true);
  });

  it('renames a directory holding workflows to anything else', async () => {
    await mkdir(path.join(root, 'ci', 'workflows'), { recursive: true });
    await writeFile(path.join(root, 'ci', 'workflows', 'build.yml'), 'on: push');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'pipelines', oldPath: 'ci' }],
    });

    expect(result.success).toBe(true);
  });

  it('refuses a move whose destination resolves into .git through a symlink', async () => {
    await symlink(path.join(root, '.git', 'hooks'), path.join(root, 'scripts'));
    await writeFile(path.join(root, 'hook.sh'), 'echo hi');

    const [result] = await moveLocalFiles({
      cwd: root,
      items: [{ newPath: 'scripts/pre-push', oldPath: 'hook.sh' }],
    });

    expect(result.success).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('workspace under a protected-named folder', () => {
  let outer: string;
  let workspace: string;

  beforeEach(async () => {
    outer = await mkdtemp(path.join(os.tmpdir(), 'auto-run-outer-'));
    workspace = path.join(outer, '.vscode', 'project');
    await mkdir(path.join(workspace, '.git', 'hooks'), { recursive: true });
    await writeFile(path.join(workspace, '.git', 'hooks', 'pre-commit'), 'exit 0');
  });

  afterEach(async () => {
    await rm(outer, { force: true, recursive: true });
  });

  it('writes ordinary files in the workspace', async () => {
    const result = await writeLocalFile({ content: 'x', cwd: workspace, path: 'src/index.ts' });

    expect(result.success).toBe(true);
  });

  it('still refuses a write through a symlink into .git', async () => {
    await symlink(path.join(workspace, '.git', 'hooks'), path.join(workspace, 'scripts'));

    const result = await writeLocalFile({
      content: 'echo hi',
      cwd: workspace,
      path: 'scripts/pre-commit',
    });

    expect(result.success).toBe(false);
    expect(await readFile(path.join(workspace, '.git', 'hooks', 'pre-commit'), 'utf8')).toBe(
      'exit 0',
    );
  });
});

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(process.platform === 'win32' || !hasGit)('configured git hooks folder', () => {
  let repo: string;
  // Set up the repository without any GIT_* the test process may have inherited.
  const git = (...args: string[]) => {
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (key.startsWith('GIT_')) delete env[key];
    }
    return execFileSync('git', args, { cwd: repo, env });
  };

  beforeEach(async () => {
    repo = await mkdtemp(path.join(os.tmpdir(), 'auto-run-hooks-'));
    git('init', '-q');
    await mkdir(path.join(repo, 'hooks'));
  });

  afterEach(async () => {
    await rm(repo, { force: true, recursive: true });
  });

  it('refuses a write into the folder core.hooksPath points at', async () => {
    git('config', 'core.hooksPath', 'hooks');

    const result = await writeLocalFile({
      content: 'echo hi',
      cwd: repo,
      path: 'hooks/pre-commit',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('core.hooksPath');
  });

  it('refuses a move into the configured hooks folder', async () => {
    git('config', 'core.hooksPath', 'hooks');
    await writeFile(path.join(repo, 'script.sh'), 'echo hi');

    const [result] = await moveLocalFiles({
      cwd: repo,
      items: [{ newPath: 'hooks/pre-commit', oldPath: 'script.sh' }],
    });

    expect(result.success).toBe(false);
  });

  it('refuses to move a hook out of the configured hooks folder', async () => {
    git('config', 'core.hooksPath', 'hooks');
    await writeFile(path.join(repo, 'hooks', 'pre-commit'), 'echo hi');

    const [result] = await moveLocalFiles({
      cwd: repo,
      items: [{ newPath: 'notes/pre-commit.txt', oldPath: 'hooks/pre-commit' }],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('core.hooksPath');
    expect(await readFile(path.join(repo, 'hooks', 'pre-commit'), 'utf8')).toBe('echo hi');
  });

  it('refuses to move the configured hooks folder itself away', async () => {
    git('config', 'core.hooksPath', 'hooks');
    await writeFile(path.join(repo, 'hooks', 'pre-commit'), 'echo hi');

    const [result] = await moveLocalFiles({
      cwd: repo,
      items: [{ newPath: 'old-hooks', oldPath: 'hooks' }],
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('core.hooksPath');
  });

  it('moves a file out of a folder named hooks when git does not run hooks from it', async () => {
    await writeFile(path.join(repo, 'hooks', 'readme.md'), 'x');

    const [result] = await moveLocalFiles({
      cwd: repo,
      items: [{ newPath: 'readme.md', oldPath: 'hooks/readme.md' }],
    });

    expect(result.success).toBe(true);
  });

  it('refuses a write into a configured hooks folder outside the repository', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'auto-run-external-hooks-'));
    try {
      git('config', 'core.hooksPath', outside);

      const result = await writeLocalFile({
        content: 'echo hi',
        cwd: repo,
        path: path.join(outside, 'pre-commit'),
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('core.hooksPath');
    } finally {
      await rm(outside, { force: true, recursive: true });
    }
  });

  it('saves a hook the user edits themselves', async () => {
    git('config', 'core.hooksPath', 'hooks');

    const result = await writeLocalFile({
      content: 'echo hi',
      cwd: repo,
      path: 'hooks/pre-commit',
      userInitiated: true,
    });

    expect(result.success).toBe(true);
  });

  it('writes a folder named hooks when git does not run hooks from it', async () => {
    const result = await writeLocalFile({ content: 'x', cwd: repo, path: 'hooks/readme.md' });

    expect(result.success).toBe(true);
  });
});
