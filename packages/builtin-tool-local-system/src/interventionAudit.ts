import { isAutoRunPath } from '@lobechat/local-file-shell/auto-run-paths';
import {
  isHomeRelativePath,
  normalizePathForScope,
  resolvePathWithScope,
} from '@lobechat/tool-runtime';
import { type DynamicInterventionResolver } from '@lobechat/types';

const SAFE_PATH_PREFIXES = ['/tmp', '/var/tmp'] as const;

interface SafePathAuditParams {
  paths: string[];
  resolveAgainstScope: string;
}

interface PathScopeAuditOptions {
  areAllPathsSafe?: (params: SafePathAuditParams) => boolean | Promise<boolean>;
}

const isWithinPathPrefixes = (targetPath: string, prefixes: readonly string[]): boolean =>
  prefixes.some((prefix) => targetPath === prefix || targetPath.startsWith(prefix + '/'));

const isPathWithinWorkingDirectory = (
  targetPath: string,
  workingDirectory: string,
  resolveAgainstScope: string,
): boolean => {
  const resolvedTarget = resolvePathWithScope(targetPath, resolveAgainstScope) ?? targetPath;
  // `~/…` is expanded to the home directory at execution time, which this
  // check cannot see — never count it as inside the working directory.
  if (isHomeRelativePath(resolvedTarget)) return false;
  const normalizedTarget = normalizePathForScope(resolvedTarget);
  const normalizedWorkingDir = normalizePathForScope(workingDirectory);

  return (
    normalizedTarget === normalizedWorkingDir ||
    normalizedTarget.startsWith(normalizedWorkingDir + '/')
  );
};

const extractPaths = (toolArgs: Record<string, any>): string[] => {
  const paths: string[] = [];
  const pathParamNames = ['path', 'file_path', 'directory', 'oldPath', 'newPath'];

  for (const paramName of pathParamNames) {
    const pathValue = toolArgs[paramName];
    if (pathValue && typeof pathValue === 'string') {
      paths.push(pathValue);
    }
  }

  if (typeof toolArgs.pattern === 'string' && toolArgs.pattern.startsWith('/')) {
    paths.push(toolArgs.pattern);
  }

  if (Array.isArray(toolArgs.items)) {
    for (const item of toolArgs.items) {
      if (typeof item === 'object') {
        if (item.oldPath) paths.push(item.oldPath);
        if (item.newPath) paths.push(item.newPath);
      }
    }
  }

  return paths;
};

const areAllPathsSafeCandidates = (paths: string[], resolveAgainstScope: string): boolean => {
  if (paths.length === 0) return false;

  return paths.every((currentPath) => {
    const resolvedPath = resolvePathWithScope(currentPath, resolveAgainstScope) ?? currentPath;
    if (isHomeRelativePath(resolvedPath)) return false;
    const normalizedPath = normalizePathForScope(resolvedPath);

    return isWithinPathPrefixes(normalizedPath, SAFE_PATH_PREFIXES);
  });
};

export const createPathScopeAudit = (
  options: PathScopeAuditOptions = {},
): DynamicInterventionResolver => {
  const { areAllPathsSafe } = options;

  return async (
    toolArgs: Record<string, any>,
    metadata?: Record<string, any>,
  ): Promise<boolean> => {
    const workingDirectory = metadata?.workingDirectory as string | undefined;
    const toolScope = toolArgs.scope as string | undefined;

    if (!workingDirectory) {
      return false;
    }

    if (toolScope && !isPathWithinWorkingDirectory(toolScope, workingDirectory, workingDirectory)) {
      return true;
    }

    const effectiveScope =
      resolvePathWithScope(toolScope, workingDirectory) ?? toolScope ?? workingDirectory;

    const paths = extractPaths(toolArgs);

    if (areAllPathsSafe && areAllPathsSafeCandidates(paths, effectiveScope)) {
      const allSafe = await areAllPathsSafe({ paths, resolveAgainstScope: effectiveScope });
      if (allSafe) return false;
    }

    return paths.some(
      (currentPath) => !isPathWithinWorkingDirectory(currentPath, workingDirectory, effectiveScope),
    );
  };
};

export const pathScopeAudit = createPathScopeAudit();

/**
 * Whether a write lands where a later, unrelated command will execute it. A
 * change there is effectively a command the user never saw, so it is shown
 * for approval even inside the working directory. Symlinks are not visible
 * here; the file tools refuse to reach such a location through one.
 */
const writesAutoRunLocation = (
  targetPath: string,
  workingDirectory: string | undefined,
  resolveAgainstScope: string | undefined,
): boolean => {
  const resolvedPath = resolvePathWithScope(targetPath, resolveAgainstScope) ?? targetPath;
  let normalizedPath = normalizePathForScope(resolvedPath);

  // Only the part below the working directory counts (see `isAutoRunPath`).
  if (workingDirectory) {
    const normalizedWorkingDir = normalizePathForScope(workingDirectory);
    if (normalizedPath.startsWith(normalizedWorkingDir + '/')) {
      normalizedPath = normalizedPath.slice(normalizedWorkingDir.length);
    }
  }

  return isAutoRunPath(normalizedPath);
};

/**
 * Path audit for calls that change files (write, edit, move). On top of the
 * working-directory fence it asks before touching files that run as code on
 * their own, wherever they are.
 */
export const createWritePathScopeAudit = (
  options: PathScopeAuditOptions = {},
): DynamicInterventionResolver => {
  const scopeAudit = createPathScopeAudit(options);

  return async (toolArgs, metadata) => {
    const workingDirectory = metadata?.workingDirectory as string | undefined;
    const toolScope = toolArgs.scope as string | undefined;
    const effectiveScope = resolvePathWithScope(toolScope, workingDirectory) ?? workingDirectory;

    if (
      extractPaths(toolArgs).some((currentPath) =>
        writesAutoRunLocation(currentPath, workingDirectory, effectiveScope),
      )
    ) {
      return true;
    }

    return scopeAudit(toolArgs, metadata);
  };
};

export const writePathScopeAudit = createWritePathScopeAudit();
