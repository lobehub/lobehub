import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getGitBranch } from '../info';
import { readOwnerMarker } from '../ownerMarker';
import { readPendingBranchReceipt, writePendingBranchReceipt } from '../pendingBranch';
import { addGitWorktree, listGitWorktrees } from '../worktrees';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const initRepo = async (parent: string, name = 'lobehub'): Promise<string> => {
  const dir = path.join(parent, name);
  await mkdir(dir, { recursive: true });
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init'], { cwd: dir });
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  await writeFile(path.join(dir, 'a.txt'), 'hello\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-m', 'init');
  return dir;
};

/**
 * The `~/.lobehub/worktrees/<repoKey>/<branchFolder>` shape `deriveWorktreePath`
 * (`@lobechat/types`, which owns the repo-key hash) hands the device.
 */
const deriveWorktreePath = (sourcePath: string, branch: string, hash = '0000beef'): string =>
  `${home}/.lobehub/worktrees/${path.basename(sourcePath)}-${hash}/${branch.replaceAll('/', '-') || 'worktree'}`;

let home: string;
let code: string;
let repo: string;

beforeEach(async () => {
  // A disposable stand-in for the home directory the server passes in.
  home = await realpath(await mkdtemp(path.join(tmpdir(), 'lfs-home-')));
  code = await realpath(await mkdtemp(path.join(tmpdir(), 'lfs-code-')));
  repo = await initRepo(code);
});

afterEach(async () => {
  await Promise.all([home, code].map((dir) => rm(dir, { force: true, recursive: true })));
});

describe('addGitWorktree', () => {
  it('creates the worktree and its missing parent folders under ~/.lobehub/worktrees', async () => {
    const worktreePath = deriveWorktreePath(repo, 'feat/x');
    const result = await addGitWorktree({ branch: 'feat/x', path: repo, worktreePath });

    expect(result.success).toBe(true);
    expect(
      result.worktreePath?.startsWith(path.join(home, '.lobehub', 'worktrees') + path.sep),
    ).toBe(true);
    expect(path.basename(result.worktreePath!)).toBe('feat-x');
    expect(await getGitBranch(result.worktreePath!)).toEqual({ branch: 'feat/x' });
    expect((await listGitWorktrees(repo)).map((w) => w.path)).toContain(result.worktreePath);
  });

  it('keeps same-named repos in separate folders', async () => {
    const other = await initRepo(path.join(code, 'other'));
    const a = await addGitWorktree({
      branch: 'feat/x',
      path: repo,
      worktreePath: deriveWorktreePath(repo, 'feat/x'),
    });
    const b = await addGitWorktree({
      branch: 'feat/x',
      path: other,
      worktreePath: deriveWorktreePath(other, 'feat/x', '1111cafe'),
    });

    expect(a.success && b.success).toBe(true);
    expect(a.worktreePath).not.toBe(b.worktreePath);
  });

  it('still lists an existing sibling worktree next to new central ones', async () => {
    const sibling = path.join(code, 'lobehub-legacy');
    git(repo, 'worktree', 'add', '-b', 'legacy', sibling);

    const result = await addGitWorktree({
      branch: 'feat/y',
      path: repo,
      worktreePath: deriveWorktreePath(repo, 'feat/y'),
    });

    expect(result.success).toBe(true);
    expect(existsSync(sibling)).toBe(true);
    const paths = (await listGitWorktrees(repo)).map((w) => w.path);
    expect(paths).toEqual(expect.arrayContaining([repo, sibling, result.worktreePath]));
  });

  it('reports an existing target folder instead of reusing it', async () => {
    const worktreePath = deriveWorktreePath(repo, 'feat/x');
    await mkdir(worktreePath, { recursive: true });

    const result = await addGitWorktree({ branch: 'feat/x', path: repo, worktreePath });

    expect(result).toEqual({
      error: `Worktree folder already exists: ${worktreePath}`,
      success: false,
    });
    expect(git(repo, 'branch', '--list', 'feat/x')).toBe('');
  });

  it('reuses only the checkout created by the same persisted worktree request', async () => {
    const worktreePath = deriveWorktreePath(repo, 'feat/x');
    const request = {
      branch: 'feat/x',
      ownerToken: 'same-request-owner-token',
      path: repo,
      worktreePath,
    };
    const result = await addGitWorktree(request);
    expect(result.success).toBe(true);
    await expect(addGitWorktree(request)).resolves.toEqual(result);
    await expect(
      addGitWorktree({ ...request, ownerToken: 'some-other-owner-token' }),
    ).resolves.toMatchObject({ success: false });
    await expect(addGitWorktree({ ...request, branch: 'feat/y' })).resolves.toMatchObject({
      success: false,
    });
  });

  it('reports an unwritable worktree root', async () => {
    // A file where the `.lobehub` folder should be makes the mkdir fail even
    // when the tests run as root (where permission bits are ignored).
    await writeFile(path.join(home, '.lobehub'), '');
    const worktreePath = deriveWorktreePath(repo, 'feat/x');

    const result = await addGitWorktree({ branch: 'feat/x', path: repo, worktreePath });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^Cannot create worktree folder .*\.lobehub.*: E[A-Z]+$/);
    expect(git(repo, 'branch', '--list', 'feat/x')).toBe('');
  });

  it('rejects an empty branch and a relative target', async () => {
    expect(
      await addGitWorktree({ branch: ' ', path: repo, worktreePath: deriveWorktreePath(repo, '') }),
    ).toEqual({ error: 'Branch name is required', success: false });
    expect(await addGitWorktree({ branch: 'feat/x', path: repo, worktreePath: 'rel/x' })).toEqual({
      error: 'Worktree path must be absolute: rel/x',
      success: false,
    });
  });
});

/**
 * A first-send worktree's branch and path are saved before the first attempt,
 * so a retry must pick up whatever that attempt left on the device.
 */
describe('addGitWorktree retrying an app-created worktree', () => {
  const ownerToken = 'first-send-owner-token';
  const branch = 'lobehub/202612121416-silky-acorn';

  const request = () => ({
    branch,
    ownerToken,
    path: repo,
    worktreePath: deriveWorktreePath(repo, branch),
  });

  /** Lock a checkout the way a crashed add leaves it, `ageMs` ago. */
  const lockAsInitializing = async (worktreePath: string, ageMs = 60 * 60 * 1000) => {
    git(repo, 'worktree', 'lock', '--reason', 'initializing', worktreePath);
    const locked = path.join(git(worktreePath, 'rev-parse', '--absolute-git-dir'), 'locked');
    const at = new Date(Date.now() - ageMs);
    await utimes(locked, at, at);
  };

  const commit = async (cwd: string, file: string) => {
    await writeFile(path.join(cwd, file), `${file}\n`);
    git(cwd, 'add', file);
    git(cwd, 'commit', '-m', file);
  };

  /** What an add killed after `-b` created its branch leaves: the branch and its receipt. */
  const leaveInterruptedBranch = async () => {
    await writePendingBranchReceipt(repo, branch, ownerToken);
    git(repo, 'branch', branch);
  };

  it('checks out the branch an interrupted add left without its folder', async () => {
    // git removes the folder of an add it was killed in, but keeps the branch.
    await leaveInterruptedBranch();

    const result = await addGitWorktree(request());

    expect(result).toEqual({ ownerToken, success: true, worktreePath: request().worktreePath });
    expect(await getGitBranch(result.worktreePath!)).toEqual({ branch });
    expect(await readOwnerMarker(result.worktreePath!)).toBe(ownerToken);
    expect(await readPendingBranchReceipt(repo, branch)).toBeUndefined();
  });

  it('never repoints a same-named branch this request did not create', async () => {
    git(repo, 'branch', branch);
    const tip = git(repo, 'rev-parse', branch);
    await commit(repo, 'b.txt');

    const result = await addGitWorktree({ ...request(), startPoint: 'main' });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already exists/);
    expect(git(repo, 'rev-parse', branch)).toBe(tip);
    expect(await readPendingBranchReceipt(repo, branch)).toBeUndefined();
  });

  it('keeps the branch receipt only while an add is unfinished', async () => {
    await expect(addGitWorktree(request())).resolves.toMatchObject({ success: true });
    expect(await readPendingBranchReceipt(repo, branch)).toBeUndefined();

    // git refuses the start point before creating any branch: nothing is left to resume.
    const other = {
      ...request(),
      branch: 'lobehub/other',
      worktreePath: deriveWorktreePath(repo, 'lobehub/other'),
    };
    await expect(addGitWorktree({ ...other, startPoint: 'no-such-branch' })).resolves.toMatchObject(
      {
        success: false,
      },
    );
    expect(await readPendingBranchReceipt(repo, 'lobehub/other')).toBeUndefined();
  });

  it('moves a leftover branch up to a start point that advanced since', async () => {
    await leaveInterruptedBranch();
    await commit(repo, 'b.txt');

    const result = await addGitWorktree({ ...request(), startPoint: 'main' });

    expect(result).toMatchObject({ startPoint: 'main', success: true });
    expect(git(result.worktreePath!, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'main'));
  });

  it('keeps refusing a branch of that name that holds its own commits', async () => {
    await writePendingBranchReceipt(repo, branch, ownerToken);
    git(repo, 'switch', '-q', '-c', branch);
    await commit(repo, 'own.txt');
    const own = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'switch', '-q', 'main');
    git(repo, 'reset', '-q', '--hard', 'HEAD');

    const result = await addGitWorktree({ ...request(), startPoint: 'main' });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already exists/);
    expect(git(repo, 'rev-parse', branch)).toBe(own);
  });

  it('starts over from an add cut short by a crash', async () => {
    const { worktreePath } = request();
    await writePendingBranchReceipt(repo, branch, ownerToken);
    git(repo, 'worktree', 'add', '-q', '-b', branch, worktreePath);
    await lockAsInitializing(worktreePath);
    await rm(path.join(worktreePath, 'a.txt'));

    const result = await addGitWorktree(request());

    expect(result).toMatchObject({ success: true, worktreePath });
    expect(existsSync(path.join(worktreePath, 'a.txt'))).toBe(true);
    expect((await listGitWorktrees(repo)).find((w) => w.path === worktreePath)?.locked).toBe(
      undefined,
    );
    expect(await readOwnerMarker(worktreePath)).toBe(ownerToken);
  });

  it('leaves a recent initializing checkout alone: an add from before a restart may still run', async () => {
    const { worktreePath } = request();
    git(repo, 'worktree', 'add', '-q', '-b', branch, worktreePath);
    await lockAsInitializing(worktreePath, 5000);

    const result = await addGitWorktree(request());

    expect(result).toEqual({
      error: `A worktree add at ${worktreePath} may still be running; try again shortly`,
      success: false,
    });
    expect(existsSync(path.join(worktreePath, 'a.txt'))).toBe(true);
    expect((await listGitWorktrees(repo)).find((w) => w.path === worktreePath)?.locked).toBe(true);
  });

  it('never adopts a locked checkout, whatever language its lock reason is in', async () => {
    const { worktreePath } = request();
    git(repo, 'worktree', 'add', '-q', '-b', branch, worktreePath);
    // A crashed add under a zh-CN git leaves its lock reason translated.
    git(repo, 'worktree', 'lock', '--reason', '初始化', worktreePath);

    const result = await addGitWorktree(request());

    expect(result).toEqual({
      error: `Worktree folder already exists: ${worktreePath}`,
      success: false,
    });
    expect(await readOwnerMarker(worktreePath)).toBeUndefined();
  });

  it('drops the registration of a crashed add whose folder is gone', async () => {
    const { worktreePath } = request();
    await writePendingBranchReceipt(repo, branch, ownerToken);
    git(repo, 'worktree', 'add', '-q', '-b', branch, worktreePath);
    await lockAsInitializing(worktreePath);
    await rm(worktreePath, { force: true, recursive: true });

    await expect(addGitWorktree(request())).resolves.toMatchObject({ success: true, worktreePath });
    expect(await getGitBranch(worktreePath)).toEqual({ branch });
  });

  it('adopts the finished checkout whose receipt was never written', async () => {
    const { worktreePath } = request();
    git(repo, 'worktree', 'add', '-q', '-b', branch, worktreePath);

    await expect(addGitWorktree(request())).resolves.toEqual({
      ownerToken,
      success: true,
      worktreePath,
    });
    expect(await readOwnerMarker(worktreePath)).toBe(ownerToken);
    await expect(
      addGitWorktree({ ...request(), ownerToken: 'another-conversation-token' }),
    ).resolves.toMatchObject({ success: false });
  });

  it('lets a retry arriving mid-add wait for that add instead of refusing it', async () => {
    const [first, retry] = await Promise.all([
      addGitWorktree(request()),
      addGitWorktree(request()),
    ]);

    expect(first).toMatchObject({ success: true });
    expect(retry).toEqual(first);
  });

  it('leaves a leftover branch to the user when the add is not the app’s own', async () => {
    git(repo, 'branch', branch);

    const result = await addGitWorktree({ ...request(), ownerToken: undefined });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already exists/);
  });
});
