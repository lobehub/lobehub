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
 * tasks and settings, CI services run the pipelines kept in theirs.
 */
const AUTO_RUN_DIRECTORIES = new Set([
  '.buildkite',
  '.circleci',
  '.git',
  '.githooks',
  '.husky',
  '.vscode',
  '.woodpecker',
]);

/**
 * Files a routine command turns into a process: package lifecycle scripts and
 * package-manager config on install, Cargo build scripts on build, direnv on
 * `cd`, hook managers on commit, CI services on push.
 */
const AUTO_RUN_FILES = new Set([
  '.drone.yml',
  '.envrc',
  '.gitlab-ci.yml',
  '.npmrc',
  '.pnpmfile.cjs',
  '.pre-commit-config.yaml',
  '.travis.yml',
  '.woodpecker.yml',
  '.yarnrc',
  '.yarnrc.yml',
  'azure-pipelines.yml',
  'bitbucket-pipelines.yml',
  'build.rs',
  'jenkinsfile',
  'lefthook.yml',
  'package.json',
]);

/**
 * Folders that only run as code under a given parent: CI runs workflows and
 * the local actions they call on every push or pull request.
 */
const AUTO_RUN_NESTED_DIRECTORIES: readonly (readonly [string, string])[] = [
  ['.github', 'actions'],
  ['.github', 'workflows'],
];

/** Every protected name or nested folder, as glob suffixes for scanning a directory tree. */
export const AUTO_RUN_NAMES: readonly string[] = [
  ...AUTO_RUN_DIRECTORIES,
  ...AUTO_RUN_FILES,
  ...AUTO_RUN_NESTED_DIRECTORIES.map((pair) => pair.join('/')),
];

/**
 * Glob patterns that find auto-run entries inside a directory being moved
 * between places named `contextNames` (its source and destination names). A
 * nested folder may straddle the boundary on either side: moving a folder
 * holding `workflows/` to `.github` creates `.github/workflows`, and moving an
 * existing `.github` away takes its live `workflows/` along, so a top-level
 * `workflows` counts in both cases.
 */
export const autoRunScanPatterns = (...contextNames: string[]): string[] => {
  const names = new Set(contextNames.map((name) => name.toLowerCase()));
  const straddling = AUTO_RUN_NESTED_DIRECTORIES.filter(([parent]) => names.has(parent)).map(
    ([, child]) => child,
  );
  return [...AUTO_RUN_NAMES.map((entry) => `**/${entry}`), ...new Set(straddling)];
};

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

  const nested = AUTO_RUN_NESTED_DIRECTORIES.some(([parent, child]) =>
    segments.some((segment, index) => segment === parent && segments[index + 1] === child),
  );
  if (nested) return true;

  return AUTO_RUN_FILES.has(segments.at(-1)!);
};
