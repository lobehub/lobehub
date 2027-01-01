import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The RPC error for a file operation that reaches into the credential store. */
export const AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE = 'Access to agent credentials is not allowed';

const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
const normalize = (target: string) => (caseInsensitive ? target.toLowerCase() : target);

const contains = (root: string, target: string) => {
  const relative = path.relative(normalize(root), normalize(target));
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
};

/**
 * `~` / `~/…` as the home directory, as the file handlers expand it before
 * they touch the path (see `filePreview.ts`, `workspaceGuard.ts`): the guard
 * must judge the path they will actually open.
 */
const expandHomePath = (target: string): string => {
  if (target === '~') return os.homedir();
  if (target.startsWith('~/') || target.startsWith('~\\')) {
    return path.join(os.homedir(), target.slice(2));
  }
  return target;
};

/**
 * `target` with every symlink resolved, also when it does not exist yet: the
 * deepest existing ancestor is resolved and the missing tail appended, so a
 * write through a linked parent directory is caught before it creates a file.
 */
const realpathOrAncestor = (target: string): string => {
  let current = target;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(current), ...tail);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return target;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
};

const ANTIGRAVITY_TOKEN_FILES = [
  'antigravity-oauth-token',
  'antigravity-oauth-token-unified',
  'antigravity-oauth-token-unified-session',
] as const;

/**
 * Derive the home directory for a credential store root: when `rootDir` is the
 * standard `<home>/.lobehub/agent-credentials` layout (including temp homes in
 * tests), use `<home>`; otherwise fall back to `os.homedir()`.
 */
const homeDirForCredentialRoot = (resolvedRoot: string, homeDir?: string): string => {
  if (homeDir) return path.resolve(homeDir);
  if (
    (path.basename(resolvedRoot) === 'agent-credentials' ||
      path.basename(resolvedRoot) === 'vault-files') &&
    path.basename(path.dirname(resolvedRoot)) === '.lobehub'
  ) {
    return path.dirname(path.dirname(resolvedRoot));
  }
  return os.homedir();
};

/**
 * Native CLI credential files outside `~/.lobehub/agent-credentials` that hold
 * bearer/refresh tokens (Antigravity's OAuth token under `~/.gemini/antigravity-cli`
 * and Codex's default `~/.codex/auth.json`). Guarded by file path so non-secret
 * sibling settings (`settings.json`, `config.toml`) remain accessible, while
 * subtree operations (copy/move/rename/trash) on parent dirs are refused.
 */
const extraAgentCredentialFiles = (resolvedRoot: string, homeDir?: string): string[] => {
  const home = homeDirForCredentialRoot(resolvedRoot, homeDir);
  const antigravityDir = path.join(home, '.gemini', 'antigravity-cli');
  return [
    ...ANTIGRAVITY_TOKEN_FILES.map((name) => path.join(antigravityDir, name)),
    path.join(home, '.codex', 'auth.json'),
  ];
};

/**
 * Whether `target` touches the agent-credential store at `rootDir` or any
 * native CLI credential file (Antigravity OAuth tokens, Codex `auth.json`),
 * after resolving `..` and symlinks on both sides. Relative targets resolve
 * against `baseDir` (the RPC's working directory) when given.
 */
export const isPathInsideAgentCredentialRoot = async (
  target: string,
  rootDir: string,
  baseDir?: string,
  /** Also true when `target` contains a protected path: an operation on a whole tree reaches it. */
  subtree = false,
  homeDir?: string,
): Promise<boolean> => {
  const resolvedRoot = path.resolve(rootDir);
  const protectedPaths = [resolvedRoot, ...extraAgentCredentialFiles(resolvedRoot, homeDir)];
  const protectedPairs = protectedPaths.map((item) => ({
    real: realpathOrAncestor(item),
    resolved: item,
  }));
  const expanded = expandHomePath(target);
  const resolved = baseDir ? path.resolve(baseDir, expanded) : path.resolve(expanded);
  const real = realpathOrAncestor(resolved);
  return [resolved, real].some((candidate) =>
    protectedPairs.some(
      ({ real: realProtected, resolved: resolvedProtected }) =>
        contains(resolvedProtected, candidate) ||
        contains(realProtected, candidate) ||
        (subtree && (contains(candidate, resolvedProtected) || contains(candidate, realProtected))),
    ),
  );
};

/** A path an RPC touches, with the directory a relative one resolves against. */
export interface GuardedPath {
  baseDir?: string;
  path: string;
  /**
   * The operation moves, copies or deletes the whole tree at `path`, so a
   * path that contains the store (`~`, `~/.lobehub`) is refused too: copying
   * it would carry the store out of the guard.
   */
  subtree?: boolean;
}

/**
 * Throw the generic access error when any of `targets` lies inside any
 * protected credential root (`~/.lobehub/agent-credentials`,
 * `~/.lobehub/vault-files`). The error never names the path or the store.
 */
export const assertOutsideProtectedRoots = async (
  targets: GuardedPath[],
  rootDirs: readonly string[],
): Promise<void> => {
  if (targets.length === 0 || rootDirs.length === 0) return;
  const checks = targets.flatMap((target) =>
    rootDirs.map((rootDir) =>
      isPathInsideAgentCredentialRoot(target.path, rootDir, target.baseDir, target.subtree),
    ),
  );
  if ((await Promise.all(checks)).some(Boolean)) {
    throw new Error(AGENT_CREDENTIAL_ACCESS_DENIED_MESSAGE);
  }
};

/**
 * Throw the generic access error when any of `targets` lies inside the
 * credential store. The error never names the path or the store.
 */
export const assertOutsideAgentCredentialRoot = async (
  targets: GuardedPath[],
  rootDir: string,
): Promise<void> => assertOutsideProtectedRoots(targets, [rootDir]);

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * The filesystem paths an LLM-facing `lobe-local-system` file tool reads, lists
 * or writes, so CLI and Desktop runtimes refuse any touch inside protected
 * credential roots (`~/.lobehub/agent-credentials` and `~/.lobehub/vault-files`).
 */
export const localSystemToolGuardedPaths = (apiName: string, args: unknown): GuardedPath[] => {
  const p = (args ?? {}) as Record<string, unknown>;
  const cwd = str(p.cwd);
  const at = (value: unknown, baseDir?: string, subtree = false): GuardedPath[] => {
    const target = str(value);
    return target ? [{ baseDir, path: target, ...(subtree && { subtree }) }] : [];
  };

  switch (apiName) {
    case 'readFile':
    case 'readLocalFile':
    case 'listFiles':
    case 'listLocalFiles':
    case 'writeFile':
    case 'writeLocalFile': {
      return at(p.path, cwd);
    }
    case 'readFiles':
    case 'readLocalFiles': {
      return list(p.paths).flatMap((target) => at(target, cwd));
    }
    case 'editFile':
    case 'editLocalFile': {
      return at(p.file_path ?? p.path, cwd);
    }
    case 'moveFiles':
    case 'moveLocalFiles': {
      return list(p.items).flatMap((item) => {
        const entry = (item ?? {}) as Record<string, unknown>;
        return [...at(entry.oldPath, cwd, true), ...at(entry.newPath, cwd)];
      });
    }
    case 'renameFile':
    case 'renameLocalFile': {
      const file = str(p.path);
      const newName = str(p.newName);
      if (!file) return [];
      return [
        { baseDir: cwd, path: file, subtree: true },
        ...(newName ? [{ baseDir: cwd, path: path.join(path.dirname(file), newName) }] : []),
      ];
    }
    case 'searchFiles':
    case 'searchLocalFiles': {
      const explicit = [
        ...at(p.directory, cwd, true),
        ...at(p.scope, cwd, true),
        ...at(p.path, cwd, true),
      ];
      return explicit.length > 0 ? explicit : at(cwd, undefined, true);
    }
    case 'globFiles':
    case 'globLocalFiles':
    case 'grepContent': {
      const explicit = [
        ...at(p.path, cwd, true),
        ...at(p.scope, cwd, true),
        ...at(p.directory, cwd, true),
      ];
      return explicit.length > 0
        ? [...explicit, ...at(cwd, undefined, true)]
        : at(cwd, undefined, true);
    }
    default: {
      return [];
    }
  }
};

/**
 * The filesystem paths a device-control file RPC reads, lists or writes, so
 * the dispatcher can refuse those inside the credential store. Methods that
 * touch no caller-chosen path (git, terminal, updates, credentials) map to
 * none. `runWorktreeFileOperation` re-enters the dispatcher with its inner
 * RPC, which is checked there.
 */
export const fileRpcGuardedPaths = (method: string, params: unknown): GuardedPath[] => {
  const p = (params ?? {}) as Record<string, unknown>;
  const at = (value: unknown, baseDir?: unknown, subtree = false): GuardedPath[] => {
    const target = str(value);
    return target ? [{ baseDir: str(baseDir), path: target, ...(subtree && { subtree }) }] : [];
  };

  switch (method) {
    case 'browseDirectory':
    case 'statPath': {
      return at(p.path);
    }
    case 'initWorkspace':
    case 'listProjectSkills':
    case 'listClaudeCodeMemory':
    case 'getProjectFileIndex':
    case 'searchProjectFiles': {
      return at(p.scope);
    }
    case 'listProjectDirectory': {
      const root = str(p.root);
      if (!root) return [];
      return at(p.relativePath ?? '.', root).concat(at(root));
    }
    case 'getLocalFilePreview':
    case 'readFileForExport':
    case 'readExternalAssetForPublish': {
      return at(p.path, p.workingDirectory);
    }
    case 'copyAssetForPublish': {
      return [...at(p.from, p.workingDirectory, true), ...at(p.to, p.workingDirectory)];
    }
    case 'moveLocalFiles': {
      return list(p.items).flatMap((item) => {
        const entry = (item ?? {}) as Record<string, unknown>;
        return [...at(entry.oldPath, undefined, true), ...at(entry.newPath)];
      });
    }
    case 'renameLocalFile': {
      const file = str(p.path);
      const newName = str(p.newName);
      if (!file) return [];
      return [
        { path: file, subtree: true },
        ...(newName ? [{ path: path.join(path.dirname(file), newName) }] : []),
      ];
    }
    case 'writeLocalFile':
    case 'createLocalFile':
    case 'createLocalDirectory': {
      return at(p.path);
    }
    case 'copyLocalFiles': {
      return list(p.items).flatMap((item) => {
        const entry = (item ?? {}) as Record<string, unknown>;
        return [...at(entry.sourcePath, undefined, true), ...at(entry.targetPath)];
      });
    }
    case 'trashLocalFiles': {
      return list(p.paths).flatMap((target) => at(target, undefined, true));
    }
    default: {
      return [];
    }
  }
};
