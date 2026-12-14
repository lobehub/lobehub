import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import fg from 'fast-glob';

import { AUTO_RUN_NAMES, isAutoRunPath } from './paths';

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

/**
 * Why changing `target` must not go ahead: it looks like an ordinary path, so
 * the call was not shown for approval, yet through a symlink it lands in an
 * auto-run location (see `./paths`). Paths that name such a location directly
 * pass: the approval audit already asked about them.
 */
export const symlinkedAutoRunError = async (target: string): Promise<string | undefined> => {
  if (isAutoRunPath(path.resolve(target))) return;

  const canonical = await canonicalPath(target);
  if (!isAutoRunPath(canonical)) return;

  return `${target} resolves through a symlink to ${canonical}, which other tools run as code. Use the real path ${canonical} instead, so the change is shown to the user for approval.`;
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
): Promise<string | undefined> => {
  const destinationError = await symlinkedAutoRunError(destination);
  if (destinationError) return destinationError;
  if (isAutoRunPath(path.resolve(source)) || isAutoRunPath(path.resolve(destination))) return;

  // Moving an existing hook out of `.git` through a symlinked parent is as
  // unaudited as writing one.
  const canonicalSource = await canonicalEntryPath(source);
  if (isAutoRunPath(canonicalSource)) {
    return `${source} resolves through a symlink to ${canonicalSource}, which other tools run as code. Use the real path ${canonicalSource} instead, so the move is shown to the user for approval.`;
  }

  const stats = await lstat(source).catch(() => undefined);
  if (!stats?.isDirectory()) return;

  const stream = fg.stream(
    AUTO_RUN_NAMES.map((name) => `**/${name}`),
    {
      caseSensitiveMatch: false,
      cwd: source,
      dot: true,
      followSymbolicLinks: false,
      ignore: ['**/node_modules/**'],
      onlyFiles: false,
      // A folder the scan cannot list may still hide one, so any error ends
      // the scan and refuses the move instead of reading as a clean tree.
      suppressErrors: false,
    },
  );

  try {
    // Leaving the loop at the first hit ends the scan.
    for await (const entry of stream) {
      return `${source} contains ${entry}, which other tools run as code. Move it with runCommand instead, so the user can review the move.`;
    }
  } catch (error) {
    return `Could not check everything inside ${source} (${(error as Error).message}). Move it with runCommand instead, so the user can review the move.`;
  }
};
