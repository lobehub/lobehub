import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import fg from 'fast-glob';

import { assertFileGrant, fileVersion, isDeviceFileWrite } from './deviceFileVersion';

const activeRoot = new AsyncLocalStorage<string>();

function deny(): never {
  throw new Error('The path is outside the approved working directory or cannot be verified.');
}

function absolute(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !path.isAbsolute(value) ||
    /\p{Cc}/u.test(value) ||
    path.resolve(value) !== value
  )
    deny();
  return value;
}

function relative(root: string, item: string) {
  const suffix = path.relative(root, item);
  if (suffix === '..' || suffix.startsWith('..' + path.sep) || path.isAbsolute(suffix)) deny();
  return suffix;
}

/** Inspect each path segment on the device. realpath alone cannot check a
 * missing destination or a dangling link that a later write might follow. */
async function physical(root: string, target: unknown, allowMissing = false) {
  const suffix = relative(root, absolute(target));
  let current = root;
  const parts = suffix ? suffix.split(path.sep) : [];
  for (const segment of parts) {
    current = path.join(current, segment);
    const stat = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (allowMissing && error.code === 'ENOENT') return;
      deny();
    });
    if (!stat) break;
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) deny();
    if (!stat.isDirectory() && current !== target) deny();
  }
  return path.join(root, suffix);
}

/** With a root in force the fallback walkers must also avoid following
 * symlinks below wildcard directories. Keep legacy and parallel callers
 * unchanged. */
export function directoryGlobOptions() {
  return activeRoot.getStore() ? { followSymbolicLinks: false } : {};
}

export async function assertDeviceSearchResult(file: string) {
  const root = activeRoot.getStore();
  if (root) await physical(root, file);
}

async function verifyPattern(scope: string, pattern: unknown) {
  if (
    typeof pattern !== 'string' ||
    pattern.length > 4096 ||
    pattern.includes('\\') ||
    /(^|[/{,])\.\.($|[/},])/.test(pattern) ||
    path.isAbsolute(pattern) ||
    pattern.startsWith('~')
  )
    deny();
  // fast-glob optimizes a literal prefix such as subdir/**/*.ts into
  // the walker's starting directory. Check it before the walk as well.
  // Bound brace expansion before asking the globber to split its walk.
  if (
    pattern.includes('{') &&
    (pattern.includes('..') || pattern.split('{').length > 4 || pattern.split(',').length > 12)
  )
    deny();
  for (const task of fg.generateTasks(pattern, { cwd: scope })) {
    await physical(scope, path.resolve(scope, task.base), true);
    if (!task.dynamic)
      for (const file of task.positive) await physical(scope, path.resolve(scope, file), true);
  }
}

async function resolveGrant(api: string, input: Record<string, unknown>) {
  const { __loopDirectory: grant, ...args } = input;
  let canonical: string;
  try {
    if (!grant || typeof grant !== 'object' || !('root' in grant) || !('path' in grant)) deny();
    const base = absolute(grant.root);
    const scope = absolute(grant.path);
    const stat = await lstat(base);
    if (!stat.isDirectory() || stat.isSymbolicLink()) deny();
    // The OS can alias system directories above an enrolled root.
    const enrolled = await realpath(base);
    canonical = await physical(enrolled, path.join(enrolled, relative(base, scope)));
    if (!(await lstat(canonical)).isDirectory()) deny();
    const checked = (value: unknown, allowMissing = false) =>
      physical(canonical, path.join(canonical, relative(scope, absolute(value))), allowMissing);
    if (args.cwd !== undefined) {
      if (args.cwd !== scope) deny();
      args.cwd = canonical;
    }
    switch (api) {
      case 'readFile':
      case 'writeFile': {
        args.path = await checked(args.path, api === 'writeFile');
        break;
      }
      case 'editFile': {
        args.file_path = await checked(args.file_path);
        break;
      }
      case 'moveFiles': {
        if (!Array.isArray(args.items) || args.items.length < 1 || args.items.length > 32) deny();
        const items = [];
        for (const item of args.items)
          items.push({
            oldPath: await checked(item.oldPath),
            newPath: await checked(item.newPath, true),
          });
        args.items = items;
        break;
      }
      case 'runCommand': {
        if (args.cwd !== canonical) deny();
        break;
      }
      case 'getCommandOutput':
      case 'killCommand': {
        break;
      }
      case 'globFiles':
      case 'grepContent':
      case 'searchFiles': {
        const directory = await checked(args.scope);
        args.scope = directory;
        for (const alias of ['cwd', 'onlyIn', 'directory', 'path']) delete args[alias];
        if (api === 'globFiles') await verifyPattern(directory, args.pattern);
        if (api === 'grepContent' && args.glob !== undefined)
          await verifyPattern(directory, args.glob);
        if (api === 'searchFiles' && args.keywords !== undefined)
          await verifyPattern(directory, '**/*' + String(args.keywords) + '*');
        break;
      }
      default: {
        deny();
      }
    }
  } catch {
    deny();
  }
  return { args, canonical };
}

function exactKeys(item: unknown, ...keys: string[]): item is Record<string, unknown> {
  return (
    !!item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    Object.keys(item).length === keys.length &&
    keys.every((key) => Object.hasOwn(item, key))
  );
}

/** Read-only query. Reject arbitrary arguments: neither the write contents
 * nor a command can arrive on the inspection path. */
export async function getFileVersion(params: unknown): Promise<{ resourceVersion: string }> {
  try {
    if (
      !exactKeys(params, 'api', 'args', '__loopDirectory') ||
      !exactKeys(params.__loopDirectory, 'path', 'root') ||
      Buffer.byteLength(JSON.stringify(params)) > 256 * 1024
    )
      deny();
    const { api, args, __loopDirectory } = params;
    if (typeof api !== 'string' || !isDeviceFileWrite(api)) deny();
    const key = api === 'moveFiles' ? 'items' : api === 'writeFile' ? 'path' : 'file_path';
    if (!exactKeys(args, key)) deny();
    const paths: unknown[] = [__loopDirectory.path, __loopDirectory.root];
    if (key === 'items') {
      if (!Array.isArray(args.items) || !args.items.length || args.items.length > 32) deny();
      for (const item of args.items) {
        if (!exactKeys(item, 'oldPath', 'newPath')) deny();
        paths.push(item.oldPath, item.newPath);
      }
    } else paths.push(args[key]);
    if (paths.some((file) => typeof file !== 'string' || Buffer.byteLength(file) > 4096)) deny();
    const checked = await resolveGrant(api, { ...args, __loopDirectory });
    const { resourceVersion } = await fileVersion(api, checked.args, checked.canonical, (file) =>
      physical(checked.canonical, file, true),
    );
    return { resourceVersion };
  } catch {
    return deny();
  }
}

/** CLI and desktop dispatch both enter here. The host freezes the registered
 * base and the narrower effective path. This check only applies to a Go
 * directory grant and never replaces sandbox policy for shell commands. */
export async function withDeviceDirectory<T>(
  api: string,
  input: Record<string, unknown>,
  run: (args: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  if (!Object.hasOwn(input, '__loopDirectory')) return run(input);
  const { args, canonical } = await resolveGrant(api, input);
  const execute = () => activeRoot.run(canonical, () => run(args));
  if (!isDeviceFileWrite(api)) return execute();
  assertFileGrant(api, input);
  const { resourceVersion } = input.__loopDirectory as { resourceVersion: string };
  const check = await fileVersion(api, args, canonical, (file) =>
    physical(canonical, file, true),
  ).catch(() => deny());
  return check.run(resourceVersion, execute);
}
