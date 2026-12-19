import { execFile } from 'node:child_process';
import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import fg from 'fast-glob';

import { autoRunScanPatterns, isAutoRunPath } from './paths';

const execFileAsync = promisify(execFile);

/**
 * The path `target` really names on disk: the real path of its deepest
 * existing ancestor plus the part that does not exist yet. A symlinked file or
 * any symlinked parent directory is followed, as a write would follow it.
 */
const canonicalPath = async (target: string): Promise<string> => {
  const pending: string[] = [];
  let current = path.resolve(target);

  for (;;) {
    try {
      return path.join(await realpath(current), ...pending.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      pending.push(path.basename(current));
      current = parent;
    }
  }
};

/**
 * Where the entry `target` names really lives: its parent is followed through
 * symlinks, the entry itself is not — moving a symlink moves the link.
 */
const canonicalEntryPath = async (target: string): Promise<string> =>
  path.join(await canonicalPath(path.dirname(path.resolve(target))), path.basename(target));

/** The nearest existing directory at or above `directory`. */
const existingDirectory = async (directory: string): Promise<string | undefined> => {
  let current = path.resolve(directory);

  for (;;) {
    try {
      if ((await stat(current))?.isDirectory()) return current;
    } catch {
      // Missing: keep walking up.
    }
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
};

/**
 * The folder git runs hooks from in the repository holding `directory`. A
 * repository can move it anywhere with `core.hooksPath`, which no fixed list
 * of names covers, so git itself answers. Outside a repository, or without
 * git, nothing runs hooks and there is no answer.
 */
const effectiveHooksDirectory = async (directory: string): Promise<string | undefined> => {
  const cwd = await existingDirectory(directory);
  if (!cwd) return;

  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--git-path', 'hooks'], {
      cwd,
      env: gitEnvironment(),
      timeout: 5000,
    });
    const hooksPath = stdout.trim();
    return hooksPath ? await canonicalPath(path.resolve(cwd, hooksPath)) : undefined;
  } catch {
    return;
  }
};

/**
 * The process environment without `GIT_*` overrides: a process started from a
 * git hook inherits `GIT_DIR` and friends, which would make git answer for
 * that repository instead of the one holding the target.
 */
const gitEnvironment = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  return env;
};

const foldCase = (input: string) =>
  process.platform === 'win32' || process.platform === 'darwin' ? input.toLowerCase() : input;

/**
 * The part of `target` below `directory` (`''` for the directory itself), or
 * undefined when `target` lies elsewhere. `path.relative` normalizes both
 * sides and handles root directories and Windows drives; case is folded where
 * the file system ignores it.
 */
const pathBelow = (target: string, directory: string): string | undefined => {
  const relative = path.relative(foldCase(directory), foldCase(target));
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return;
  }
  return relative;
};

const isWithin = (target: string, directory: string) => pathBelow(target, directory) !== undefined;

/**
 * Whether the approval audit asked about `target`: it matches only the part
 * below the working directory (see `isAutoRunPath`), compared the same way,
 * so a workspace that itself sits under, say, `~/.vscode/` gets no free pass.
 */
const namesAutoRunPath = (target: string, cwd?: string): boolean => {
  const resolved = path.resolve(target);
  const below = cwd ? pathBelow(resolved, path.resolve(cwd)) : undefined;
  return isAutoRunPath(below || resolved);
};

/**
 * Whether `canonical` (a real path) lies in an auto-run location, judged by
 * the part below the real working directory as the audit judges named paths.
 */
const reachesAutoRunPath = async (canonical: string, cwd?: string): Promise<boolean> => {
  const below = cwd ? pathBelow(canonical, await canonicalPath(cwd)) : undefined;
  return isAutoRunPath(below ?? canonical);
};

/**
 * Why changing `target` must not go ahead: it looks like an ordinary path, so
 * the call was not shown for approval, yet it lands in an auto-run location
 * (see `./paths`) through a symlink, or in the folder the repository has git
 * run hooks from. Paths that name a protected location directly pass: the
 * approval audit already asked about them.
 */
export const hiddenAutoRunError = async (
  target: string,
  cwd?: string,
): Promise<string | undefined> => {
  if (namesAutoRunPath(target, cwd)) return;

  const canonical = await canonicalPath(target);
  if (await reachesAutoRunPath(canonical, cwd)) {
    return `${target} resolves through a symlink to ${canonical}, which other tools run as code. Use the real path ${canonical} instead, so the change is shown to the user for approval.`;
  }

  return configuredHooksError(target, canonical, cwd);
};

/**
 * Why `target` (really at `canonical`) is off limits: it lies in the folder
 * the repository has git run hooks from. With `containsHooks`, a directory
 * that holds that folder counts too, as moving it away takes the hooks along.
 */
const configuredHooksError = async (
  target: string,
  canonical: string,
  cwd?: string,
  containsHooks = false,
): Promise<string | undefined> => {
  // Ask both the repository holding the target and the one the agent works
  // in: `core.hooksPath` may point outside the repository (say, under /tmp),
  // where the target's own folder knows nothing of it.
  const askFrom = [path.dirname(canonical), ...(cwd ? [cwd] : [])];
  for (const from of askFrom) {
    const hooksDirectory = await effectiveHooksDirectory(from);
    if (!hooksDirectory) continue;
    if (isWithin(canonical, hooksDirectory)) {
      return `${target} is inside ${hooksDirectory}, the folder git runs hooks from in this repository (core.hooksPath). Change it with runCommand instead, so the user can review it.`;
    }
    if (containsHooks && isWithin(hooksDirectory, canonical)) {
      return `${target} holds ${hooksDirectory}, the folder git runs hooks from in this repository (core.hooksPath). Move it with runCommand instead, so the user can review the move.`;
    }
  }
};

/**
 * Why moving `source` to `destination` must not go ahead: a directory that
 * carries an auto-run entry (a nested `package.json`, `.git`, ...) would
 * become live at its new place, while neither path the approval audit saw
 * names one. Dependencies are not scanned: installs do not run their scripts
 * again from where they already are.
 */
export const movedAutoRunError = async (
  source: string,
  destination: string,
  cwd?: string,
): Promise<string | undefined> => {
  const destinationError = await hiddenAutoRunError(destination, cwd);
  if (destinationError) return destinationError;
  if (namesAutoRunPath(source, cwd) || namesAutoRunPath(destination, cwd)) return;

  // Moving an existing hook out of `.git` through a symlinked parent is as
  // unaudited as writing one.
  const canonicalSource = await canonicalEntryPath(source);
  if (await reachesAutoRunPath(canonicalSource, cwd)) {
    return `${source} resolves through a symlink to ${canonicalSource}, which other tools run as code. Use the real path ${canonicalSource} instead, so the move is shown to the user for approval.`;
  }

  // A hook in the folder `core.hooksPath` names looks like any other file, so
  // moving it out (or moving that folder away) must be checked by location.
  const sourceHooksError = await configuredHooksError(source, canonicalSource, cwd, true);
  if (sourceHooksError) return sourceHooksError;

  // The dependency tree itself is not scanned either (see above). A single
  // package moved out of it is, since it may become a project of its own.
  if (path.basename(path.resolve(source)).toLowerCase() === 'node_modules') return;

  let isDirectory = false;
  try {
    isDirectory = Boolean((await lstat(source))?.isDirectory());
  } catch {
    // Nothing to scan.
  }
  if (!isDirectory) return;

  // Both ends give context: a folder that is `.github` now or becomes one has
  // live `workflows/` at its top level.
  const patterns = autoRunScanPatterns(
    path.basename(path.resolve(source)),
    path.basename(path.resolve(destination)),
  );
  const stream = fg.stream(patterns, {
    caseSensitiveMatch: false,
    cwd: source,
    dot: true,
    followSymbolicLinks: false,
    ignore: ['**/node_modules/**'],
    onlyFiles: false,
    // A folder the scan cannot list may still hide one, so any error ends
    // the scan and refuses the move instead of reading as a clean tree.
    suppressErrors: false,
  });

  try {
    // Leaving the loop at the first hit ends the scan.
    for await (const entry of stream) {
      return `${source} contains ${entry}, which other tools run as code. Move it with runCommand instead, so the user can review the move.`;
    }
  } catch (error) {
    return `Could not check everything inside ${source} (${(error as Error).message}). Move it with runCommand instead, so the user can review the move.`;
  }
};
