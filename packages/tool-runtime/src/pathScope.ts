import path from 'path-browserify-esm';

const normalizeDriveLetter = (input: string): string =>
  input.replace(/^[A-Z]:/i, (match) => match.toLowerCase());

const toNormalizedAbsolute = (input: string): string => {
  const trimmed = input.trim();
  const withPosixSeparators = trimmed.replaceAll('\\', '/');
  const withNormalizedDrive = normalizeDriveLetter(withPosixSeparators);

  if (withNormalizedDrive === '') return '/';

  const hasDriveLetter = /^[A-Z]:/i.test(withNormalizedDrive);
  const hasLeadingSlash = withNormalizedDrive.startsWith('/');
  const absolutePath =
    hasDriveLetter || hasLeadingSlash ? withNormalizedDrive : `/${withNormalizedDrive}`;

  return path.normalize(absolutePath);
};

export const normalizePathForScope = (input: string): string => {
  const normalized = toNormalizedAbsolute(input);
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
};

const isAbsolutePath = (input: string): boolean => {
  if (path.isAbsolute(input)) return true;
  return /^[A-Z]:[/\\]/i.test(input) || input.startsWith('\\\\') || input.startsWith('\\');
};

/**
 * Whether `input` starts with a home-directory shorthand (`~`, `~/…`, `~\\…`).
 *
 * The file executors expand exactly these forms to the user's home directory
 * (see `expandTilde` in `@lobechat/local-file-shell`), so such a path points
 * outside any scope it is "joined" onto. It must be kept as-is, never treated
 * as relative to the working directory.
 */
export const isHomeRelativePath = (input: string): boolean =>
  // Match the raw value only: `expandTilde` does not trim, so ` ~/x` stays a
  // relative path at execution time and must be anchored to the scope here too.
  input === '~' || input.startsWith('~/') || input.startsWith('~\\');

/**
 * Resolve a path against a scope (CWD).
 * - No path provided → use scope as default
 * - Absolute path → use as-is, ignore scope
 * - Home-relative path (`~/…`) → use as-is, the executor expands it to home
 * - Relative path → join with scope
 * - No scope → return path as-is
 */
export const resolvePathWithScope = (
  inputPath: string | undefined,
  scope: string | undefined,
): string | undefined => {
  if (!scope) return inputPath;
  if (!inputPath) return scope;
  if (isAbsolutePath(inputPath) || isHomeRelativePath(inputPath)) return inputPath;
  return path.join(scope, inputPath);
};

/**
 * Resolve a `scope`-bearing args object, filling the target path field from scope.
 * Returns a shallow copy only if the path field was actually changed.
 */
/**
 * System paths that are always allowed (e.g. /tmp for temporary files)
 */
const ALWAYS_ALLOWED_PATHS = ['/tmp'];

/**
 * Check if a path is within the working directory or an always-allowed path.
 * When `resolveAgainstScope` is provided, relative `targetPath` is resolved against it.
 */
export const isPathWithinScope = (
  targetPath: string,
  workingDirectory: string,
  resolveAgainstScope?: string,
): boolean => {
  const resolvedTarget =
    resolvePathWithScope(targetPath, resolveAgainstScope ?? workingDirectory) ?? targetPath;
  // The home directory is not known here, so a `~` path can't be placed
  // relative to the working directory — treat it as out of scope.
  if (isHomeRelativePath(resolvedTarget)) return false;
  const normalizedTarget = normalizePathForScope(resolvedTarget);
  const normalizedWorkingDir = normalizePathForScope(workingDirectory);

  // Allow if within working directory
  if (
    normalizedTarget === normalizedWorkingDir ||
    normalizedTarget.startsWith(normalizedWorkingDir + '/')
  ) {
    return true;
  }

  // Allow system temp directories
  return ALWAYS_ALLOWED_PATHS.some((allowed) => {
    const normalizedAllowed = normalizePathForScope(allowed);
    return (
      normalizedTarget === normalizedAllowed || normalizedTarget.startsWith(normalizedAllowed + '/')
    );
  });
};

export const resolveArgsWithScope = <T extends { scope?: string }>(
  args: T,
  pathField: string,
  fallbackScope?: string,
): T => {
  const resolvedScope = resolvePathWithScope(args.scope, fallbackScope);
  const scope = resolvedScope ?? args.scope ?? fallbackScope;
  const currentPath = (args as Record<string, any>)[pathField] as string | undefined;
  const resolved = resolvePathWithScope(currentPath, scope);
  if (resolved === currentPath) return args;
  return { ...args, [pathField]: resolved };
};
