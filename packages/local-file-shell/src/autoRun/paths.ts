/**
 * Locations inside a project whose contents other programs run on their own.
 * Writing one is effectively authoring a command the user never saw, so the
 * approval audit asks before it and the file tools refuse to reach one
 * indirectly (see `./guard`).
 *
 * Pure string logic with no Node imports: the approval audit runs in the
 * browser as well as on the server.
 */

/**
 * Directories: git runs hooks and config-defined commands on commit/checkout
 * (`.git` may also be a file in worktrees and submodules that points git
 * elsewhere), hook managers install from their folder, editors run workspace
 * tasks and settings.
 */
const AUTO_RUN_DIRECTORIES = new Set(['.git', '.githooks', '.husky', '.vscode']);

/**
 * Files a routine command turns into a process: package lifecycle scripts and
 * package-manager config on install, direnv on `cd`, hook managers on commit.
 */
const AUTO_RUN_FILES = new Set([
  '.envrc',
  '.npmrc',
  '.pnpmfile.cjs',
  '.pre-commit-config.yaml',
  '.yarnrc',
  '.yarnrc.yml',
  'lefthook.yml',
  'package.json',
]);

/** Every protected name, for scanning a directory tree. */
export const AUTO_RUN_NAMES: readonly string[] = [...AUTO_RUN_DIRECTORIES, ...AUTO_RUN_FILES];

/**
 * Whether a path lies in an auto-run location. Either separator is accepted
 * and case is ignored: case-insensitive file systems (macOS, Windows) treat
 * `.GIT` as `.git`. Pass the part of the path below the project root when it
 * is known, so a project that itself lives under, say, `~/.vscode/` is not one
 * big protected location.
 */
export const isAutoRunPath = (targetPath: string): boolean => {
  const segments = targetPath
    .toLowerCase()
    .split(/[/\\]/)
    .filter((segment) => segment && segment !== '.');
  if (segments.length === 0) return false;

  if (segments.some((segment) => AUTO_RUN_DIRECTORIES.has(segment))) return true;

  return AUTO_RUN_FILES.has(segments.at(-1)!);
};
