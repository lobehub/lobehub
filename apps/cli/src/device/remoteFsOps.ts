import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { type ClientSession, openRemoteFs, type RemoteFs } from 'boxide';

import {
  fastEditRemoteFile,
  fastReadRemoteFile,
  fastWriteRemoteFile,
  supportsFastFs,
} from './fastFsClient';
import { remotePathApiFor } from './remoteContextFs';
import {
  applyExactEdit,
  formatDirectoryEntries,
  formatDirectoryListing,
  formatTextLines,
  isBinaryBuffer,
  MAX_COPY_BYTES,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES,
  MAX_TEXT_READ_BYTES,
  type RemoteDirectoryEntry,
} from './textOps';

export {
  buildUnifiedDiff,
  formatDirectoryEntries,
  formatDirectoryListing,
  type FormattedTextSlice,
  formatTextLines,
  isBinaryBuffer,
  type RemoteDirectoryEntry,
} from './textOps';

const MAX_ANCESTOR_SEARCH_DEPTH = 32;

const IMAGE_EXTENSIONS = new Set([
  '.avif',
  '.bmp',
  '.gif',
  '.ico',
  '.jpeg',
  '.jpg',
  '.png',
  '.webp',
]);

/**
 * Non-image binary document formats that native CLI file readers (e.g. Claude
 * Code `Read`) can inspect directly once fetched to a local temp path.
 */
const LOCAL_FETCH_DOCUMENT_EXTENSIONS = new Set(['.pdf']);

const DIRECTORY_ERROR_PATTERN = /EISDIR|is a directory|illegal operation on a directory/i;

export type OpenRemoteFsFn = (
  client: ClientSession,
  root: string,
  options?: { readOnly?: boolean },
) => Promise<RemoteFs>;

export interface ResolvedRemoteTarget {
  /** Display path used in headers and diffs. */
  displayPath: string;
  /** Directory passed to `openRemoteFs(client, mountRoot)`. Empty string mounts remote `$HOME`. */
  mountRoot: string;
  /** Path relative to `mountRoot` passed to `RemoteFs` methods (always POSIX `/` separated). */
  relPath: string;
}

const isAbsoluteRemotePath = (targetPath: string): boolean =>
  targetPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(targetPath) || targetPath.startsWith('\\\\');

const toRemoteFsRel = (rel: string): string => rel.replaceAll('\\', '/').replace(/^\/+/, '');

/**
 * Splits a user-supplied remote file path + optional default `cwd` into the
 * `(mountRoot, relPath)` pair `boxide`'s `openRemoteFs` expects.
 *
 * - `~/foo/bar` or `~`: mounts `''` (remote `$HOME`) with relative `foo/bar`
 * - Relative path with `defaultCwd`: resolves against `defaultCwd`
 * - Relative path without `defaultCwd`: mounts `''` (remote `$HOME`)
 * - Absolute path: mounts `dirname(path)` with `basename(path)`
 */
export const resolveRemoteFsTarget = (
  rawPath: string,
  defaultCwd?: string,
): ResolvedRemoteTarget => {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error('Remote path cannot be empty.');
  }

  // `~` or `~/...` or `~\...`: always relative to remote $HOME (mountRoot = '').
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const sub = trimmed.slice(2).replaceAll('\\', '/');
    const normalized = path.posix.normalize(sub || '.');
    if (normalized === '..' || normalized.startsWith('../')) {
      throw new Error(`Path "${rawPath}" escapes the remote home directory.`);
    }
    return {
      displayPath: trimmed,
      mountRoot: '',
      relPath: normalized === '.' ? '' : normalized,
    };
  }

  const useWin =
    remotePathApiFor(trimmed) === path.win32 ||
    (!!defaultCwd && remotePathApiFor(defaultCwd) === path.win32);
  const pathApi = useWin ? path.win32 : path.posix;

  if (isAbsoluteRemotePath(trimmed)) {
    const normalized = pathApi.normalize(trimmed);
    const dir = pathApi.dirname(normalized);
    const base = pathApi.basename(normalized);
    return {
      displayPath: normalized,
      mountRoot: dir,
      relPath: toRemoteFsRel(base),
    };
  }

  if (defaultCwd?.trim()) {
    const cwdTrimmed = defaultCwd.trim();
    if (cwdTrimmed === '~' || cwdTrimmed.startsWith('~/') || cwdTrimmed.startsWith('~\\')) {
      const cwdSub = cwdTrimmed.slice(2).replaceAll('\\', '/');
      const combined = path.posix.normalize(path.posix.join(cwdSub, trimmed.replaceAll('\\', '/')));
      if (combined === '..' || combined.startsWith('../')) {
        throw new Error(`Path "${rawPath}" escapes the remote home directory.`);
      }
      return {
        displayPath: combined ? `~/${combined}` : '~',
        mountRoot: '',
        relPath: combined === '.' ? '' : combined,
      };
    }
    const resolved = pathApi.resolve(cwdTrimmed, trimmed);
    const dir = pathApi.dirname(resolved);
    const base = pathApi.basename(resolved);
    return {
      displayPath: resolved,
      mountRoot: dir,
      relPath: toRemoteFsRel(base),
    };
  }

  const normalized = path.posix.normalize(trimmed.replaceAll('\\', '/'));
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new Error(
      `Relative path "${rawPath}" escapes remote home; pass an absolute path or set --cwd.`,
    );
  }
  return {
    displayPath: normalized,
    mountRoot: '',
    relPath: normalized === '.' ? '' : normalized,
  };
};

const wrapMountError = (err: unknown, displayPath: string): Error => {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('not a served root') || msg.includes('PERMISSION') || msg.includes('EACCES')) {
    return new Error(
      `Path "${displayPath}" is outside the remote device's served roots (${msg}). Use \`lh device exec -- sh -c '...'\` for system paths outside served directories.`,
    );
  }
  return err instanceof Error ? err : new Error(msg);
};

/**
 * Mounts the nearest existing ancestor directory of `target.mountRoot` (walking up when creating
 * new nested directories) and returns the mounted `RemoteFs` plus the adjusted relative path.
 */
const openRemoteFsForTarget = async (
  client: ClientSession,
  target: ResolvedRemoteTarget,
  options: { allowMissingAncestors?: boolean; openFs?: OpenRemoteFsFn; readOnly: boolean },
): Promise<{ fs: RemoteFs; relPath: string; walkedMissingAncestors: boolean }> => {
  const openFs = options.openFs ?? openRemoteFs;
  if (!target.mountRoot) {
    try {
      const fs = await openFs(client, '', { readOnly: options.readOnly });
      return { fs, relPath: target.relPath, walkedMissingAncestors: false };
    } catch (err) {
      throw wrapMountError(err, target.displayPath);
    }
  }

  const pathApi = remotePathApiFor(target.mountRoot);
  let currentRoot = target.mountRoot;
  const suffixParts: string[] = target.relPath ? [target.relPath] : [];

  for (let depth = 0; depth < MAX_ANCESTOR_SEARCH_DEPTH; depth += 1) {
    try {
      const fs = await openFs(client, currentRoot, { readOnly: options.readOnly });
      return { fs, relPath: suffixParts.join('/'), walkedMissingAncestors: depth > 0 };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isNotFound =
        msg.includes('does not exist') || msg.includes('NOT_FOUND') || msg.includes('ENOENT');
      if (!options.allowMissingAncestors || !isNotFound) {
        throw wrapMountError(err, target.displayPath);
      }
      const parent = pathApi.dirname(currentRoot);
      const base = pathApi.basename(currentRoot);
      if (parent === currentRoot || !base) {
        throw wrapMountError(err, target.displayPath);
      }
      suffixParts.unshift(base);
      currentRoot = parent;
    }
  }

  throw new Error(`Could not find an existing ancestor directory for "${target.displayPath}".`);
};

export const isImageFilePath = (filePath: string): boolean =>
  IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());

export const isLocalFetchDocumentPath = (filePath: string): boolean =>
  LOCAL_FETCH_DOCUMENT_EXTENSIONS.has(path.extname(filePath).toLowerCase());

export interface RemoteReadItemResult {
  bytes: number;
  content?: string;
  endLine?: number;
  entries?: RemoteDirectoryEntry[];
  error?: string;
  kind: 'binary' | 'directory' | 'document' | 'error' | 'image' | 'text';
  localFilePath?: string;
  localImagePath?: string;
  path: string;
  startLine?: number;
  totalEntries?: number;
  totalLines?: number;
  truncated?: boolean;
}

const defaultImageTempDir = (deviceId: string) =>
  path.join(os.tmpdir(), 'lobe-remote-images', deviceId.replaceAll(/[^\w-]/g, '_'));

const defaultDocumentTempDir = (deviceId: string) =>
  path.join(os.tmpdir(), 'lobe-remote-files', deviceId.replaceAll(/[^\w-]/g, '_'));

const writeTempMediaFile = (
  deviceId: string,
  displayPath: string,
  bytes: Uint8Array,
  options: { defaultBase: string; defaultDir: string; defaultExt: string; dirOverride?: string },
): string => {
  const dir = options.dirOverride ?? options.defaultDir;
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const ext = path.extname(displayPath).toLowerCase() || options.defaultExt;
  const base = path
    .basename(displayPath, path.extname(displayPath))
    .replaceAll(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 48);
  const hash = createHash('sha256').update(displayPath).update(bytes).digest('hex').slice(0, 12);
  const outPath = path.join(dir, `${base || options.defaultBase}-${hash}${ext}`);
  writeFileSync(outPath, bytes, { mode: 0o600 });
  return outPath;
};

const writeTempImage = (
  deviceId: string,
  displayPath: string,
  bytes: Uint8Array,
  imageDir?: string,
): string =>
  writeTempMediaFile(deviceId, displayPath, bytes, {
    defaultBase: 'image',
    defaultDir: defaultImageTempDir(deviceId),
    defaultExt: '.img',
    dirOverride: imageDir,
  });

const writeTempDocument = (
  deviceId: string,
  displayPath: string,
  bytes: Uint8Array,
  fileDir?: string,
): string =>
  writeTempMediaFile(deviceId, displayPath, bytes, {
    defaultBase: 'document',
    defaultDir: defaultDocumentTempDir(deviceId),
    defaultExt: '.bin',
    dirOverride: fileDir,
  });

const readDirectoryViaRemoteFs = async (
  fs: RemoteFs,
  relPath: string,
  displayPath: string,
  options: { limit?: number; offset?: number },
): Promise<RemoteReadItemResult> => {
  const dirents = await fs.readdir(relPath, { withFileTypes: true });
  const rawEntries: RemoteDirectoryEntry[] = dirents.map((entry) => ({
    kind: entry.isDirectory()
      ? 'dir'
      : entry.isSymbolicLink()
        ? 'symlink'
        : entry.isFile()
          ? 'file'
          : 'other',
    name: entry.name,
  }));
  const formatted = formatDirectoryEntries(rawEntries, {
    limit: options.limit,
    offset: options.offset,
  });
  return {
    bytes: Buffer.byteLength(formatted.content, 'utf8'),
    content: formatted.content,
    entries: formatted.entries,
    kind: 'directory',
    path: displayPath,
    totalEntries: formatted.totalEntries,
    truncated: formatted.truncated,
  };
};

/**
 * Batch-reads one or more remote files (or directories) over a single RBEP
 * `ClientSession`. Images and PDFs are materialized into a local temp path so
 * native model readers can inspect them directly without extra commands.
 */
export const readRemoteFiles = async (
  client: ClientSession,
  paths: string[],
  options: {
    cwd?: string;
    deviceId: string;
    fileDir?: string;
    imageDir?: string;
    limit?: number;
    offset?: number;
    openFs?: OpenRemoteFsFn;
    raw?: boolean;
  },
): Promise<RemoteReadItemResult[]> =>
  Promise.all(
    paths.map(async (rawPath): Promise<RemoteReadItemResult> => {
      let target: ResolvedRemoteTarget;
      try {
        target = resolveRemoteFsTarget(rawPath, options.cwd);
      } catch (err) {
        return {
          bytes: 0,
          error: err instanceof Error ? err.message : String(err),
          kind: 'error',
          path: rawPath,
        };
      }

      // Fast path: 1-RTT compound read via `lobehub.fs-ops-v1` when negotiated.
      if (supportsFastFs(client)) {
        try {
          if (isImageFilePath(target.displayPath)) {
            const { meta, stdout } = await fastReadRemoteFile(
              client,
              { cwd: options.cwd, maxBytes: MAX_IMAGE_BYTES, path: rawPath },
              target.displayPath,
            );
            const localImagePath = writeTempImage(
              options.deviceId,
              target.displayPath,
              stdout,
              options.imageDir,
            );
            return {
              bytes: meta.bytes,
              kind: 'image',
              localImagePath,
              path: target.displayPath,
            };
          }

          if (isLocalFetchDocumentPath(target.displayPath)) {
            const { meta, stdout } = await fastReadRemoteFile(
              client,
              { cwd: options.cwd, maxBytes: MAX_DOCUMENT_BYTES, path: rawPath },
              target.displayPath,
            );
            const localFilePath = writeTempDocument(
              options.deviceId,
              target.displayPath,
              stdout,
              options.fileDir,
            );
            return {
              bytes: meta.bytes,
              kind: 'document',
              localFilePath,
              path: target.displayPath,
            };
          }

          const { meta, stdout } = await fastReadRemoteFile(
            client,
            {
              cwd: options.cwd,
              maxBytes: MAX_TEXT_READ_BYTES,
              path: rawPath,
              slice: {
                detectBinary: true,
                limit: options.limit,
                offset: options.offset,
                raw: options.raw,
              },
            },
            target.displayPath,
          );
          if (meta.kind === 'directory') {
            const entries = JSON.parse(stdout.toString('utf8')) as RemoteDirectoryEntry[];
            const totalEntries = meta.totalEntries ?? entries.length;
            const content = formatDirectoryListing(entries, totalEntries);
            return {
              bytes: Buffer.byteLength(content, 'utf8'),
              content,
              entries,
              kind: 'directory',
              path: target.displayPath,
              totalEntries,
              truncated: Boolean(meta.truncated),
            };
          }
          if (meta.kind === 'binary') {
            return {
              bytes: meta.bytes,
              error: `Binary file (${meta.bytes} bytes). Use \`lh device cp remote:${target.displayPath} <localPath>\` to copy it.`,
              kind: 'binary',
              path: target.displayPath,
            };
          }
          return {
            bytes: meta.bytes,
            content: stdout.toString('utf8'),
            endLine: meta.endLine,
            kind: 'text',
            path: target.displayPath,
            startLine: meta.startLine,
            totalLines: meta.totalLines,
            truncated: meta.truncated,
          };
        } catch (err) {
          return {
            bytes: 0,
            error: err instanceof Error ? err.message : String(err),
            kind: 'error',
            path: target.displayPath,
          };
        }
      }

      let opened: { fs: RemoteFs; relPath: string };
      try {
        opened = await openRemoteFsForTarget(client, target, {
          openFs: options.openFs,
          readOnly: true,
        });
      } catch (err) {
        // Reading a served root directory itself (e.g. `$HOME`) puts its parent in
        // `mountRoot`, which is outside served roots; retry mounting the path directly.
        if (target.mountRoot && target.relPath && isAbsoluteRemotePath(target.displayPath)) {
          try {
            const openFs = options.openFs ?? openRemoteFs;
            const directFs = await openFs(client, target.displayPath, { readOnly: true });
            opened = { fs: directFs, relPath: '' };
          } catch {
            return {
              bytes: 0,
              error: err instanceof Error ? err.message : String(err),
              kind: 'error',
              path: target.displayPath,
            };
          }
        } else {
          return {
            bytes: 0,
            error: err instanceof Error ? err.message : String(err),
            kind: 'error',
            path: target.displayPath,
          };
        }
      }

      try {
        if (!opened.relPath && typeof opened.fs.readdir === 'function') {
          return await readDirectoryViaRemoteFs(opened.fs, '', target.displayPath, options);
        }

        if (isImageFilePath(target.displayPath)) {
          const bytes = await opened.fs.readFile(opened.relPath, { maxBytes: MAX_IMAGE_BYTES });
          const localImagePath = writeTempImage(
            options.deviceId,
            target.displayPath,
            bytes,
            options.imageDir,
          );
          return {
            bytes: bytes.byteLength,
            kind: 'image',
            localImagePath,
            path: target.displayPath,
          };
        }

        if (isLocalFetchDocumentPath(target.displayPath)) {
          const bytes = await opened.fs.readFile(opened.relPath, { maxBytes: MAX_DOCUMENT_BYTES });
          const localFilePath = writeTempDocument(
            options.deviceId,
            target.displayPath,
            bytes,
            options.fileDir,
          );
          return {
            bytes: bytes.byteLength,
            kind: 'document',
            localFilePath,
            path: target.displayPath,
          };
        }

        let bytes: Uint8Array;
        try {
          bytes = await opened.fs.readFile(opened.relPath, { maxBytes: MAX_TEXT_READ_BYTES });
        } catch (readErr) {
          const msg = readErr instanceof Error ? readErr.message : String(readErr);
          if (DIRECTORY_ERROR_PATTERN.test(msg) && typeof opened.fs.readdir === 'function') {
            return await readDirectoryViaRemoteFs(
              opened.fs,
              opened.relPath,
              target.displayPath,
              options,
            );
          }
          throw readErr;
        }
        if (isBinaryBuffer(bytes)) {
          return {
            bytes: bytes.byteLength,
            error: `Binary file (${bytes.byteLength} bytes). Use \`lh device cp remote:${target.displayPath} <localPath>\` to copy it.`,
            kind: 'binary',
            path: target.displayPath,
          };
        }

        const text = Buffer.from(bytes).toString('utf8');
        const slice = formatTextLines(text, {
          limit: options.limit,
          offset: options.offset,
          raw: options.raw,
        });
        return {
          bytes: bytes.byteLength,
          content: slice.content,
          endLine: slice.endLine,
          kind: 'text',
          path: target.displayPath,
          startLine: slice.startLine,
          totalLines: slice.totalLines,
          truncated: slice.truncated,
        };
      } catch (err) {
        return {
          bytes: 0,
          error: err instanceof Error ? err.message : String(err),
          kind: 'error',
          path: target.displayPath,
        };
      } finally {
        opened.fs.close();
      }
    }),
  );

export interface RemoteEditResult {
  diff: string;
  dryRun: boolean;
  path: string;
  replacements: number;
}

/**
 * Exact search-and-replace edit on a remote file over RBEP (1-RTT via
 * `lobehub.fs-ops-v1`, falling back to `openRemoteFs` for older Hands),
 * returning a unified diff. Fails cleanly on missing or ambiguous matches.
 */
export const editRemoteFile = async (
  client: ClientSession,
  rawPath: string,
  options: {
    cwd?: string;
    dryRun?: boolean;
    newString: string;
    oldString: string;
    openFs?: OpenRemoteFsFn;
    replaceAll?: boolean;
  },
): Promise<RemoteEditResult> => {
  if (options.oldString.length === 0) {
    throw new Error(
      '`old` text cannot be empty. Use `lh device write` to create or replace a file.',
    );
  }
  if (options.oldString === options.newString) {
    throw new Error('`old` and `new` text are identical; nothing to edit.');
  }

  const target = resolveRemoteFsTarget(rawPath, options.cwd);

  if (supportsFastFs(client)) {
    const { diff, meta } = await fastEditRemoteFile(
      client,
      {
        cwd: options.cwd,
        displayPath: target.displayPath,
        dryRun: options.dryRun,
        maxBytes: MAX_TEXT_READ_BYTES,
        path: rawPath,
        replaceAll: options.replaceAll,
      },
      { newString: options.newString, oldString: options.oldString },
      target.displayPath,
    );
    return {
      diff,
      dryRun: meta.dryRun,
      path: target.displayPath,
      replacements: meta.replacements,
    };
  }

  const { fs, relPath } = await openRemoteFsForTarget(client, target, {
    openFs: options.openFs,
    readOnly: Boolean(options.dryRun),
  });

  try {
    const before = await fs.readFile(relPath, {
      encoding: 'utf8',
      maxBytes: MAX_TEXT_READ_BYTES,
    });
    const edited = applyExactEdit(target.displayPath, before, {
      newString: options.newString,
      oldString: options.oldString,
      replaceAll: options.replaceAll,
    });

    if (!options.dryRun) {
      await fs.writeFile(relPath, edited.after);
    }

    return {
      diff: edited.diff,
      dryRun: Boolean(options.dryRun),
      path: target.displayPath,
      replacements: edited.replacements,
    };
  } finally {
    fs.close();
  }
};

export interface RemoteWriteResult {
  appended: boolean;
  bytes: number;
  created: boolean;
  lines: number;
  path: string;
}

const countContentLines = (content: string | Uint8Array): number => {
  if (typeof content !== 'string' || content.length === 0) return 0;
  return content.split('\n').length - (content.endsWith('\n') ? 1 : 0);
};

/**
 * Writes (or appends) a file on the remote device over RBEP (1-RTT via
 * `lobehub.fs-ops-v1`, falling back to `openRemoteFs` for older Hands),
 * optionally creating missing parent directories.
 */
export const writeRemoteFile = async (
  client: ClientSession,
  rawPath: string,
  options: {
    append?: boolean;
    content: string | Uint8Array;
    cwd?: string;
    mkdir?: boolean;
    openFs?: OpenRemoteFsFn;
  },
): Promise<RemoteWriteResult> => {
  const target = resolveRemoteFsTarget(rawPath, options.cwd);
  const lines = countContentLines(options.content);

  if (supportsFastFs(client)) {
    const payload =
      typeof options.content === 'string'
        ? Buffer.from(options.content, 'utf8')
        : Buffer.from(options.content);
    const meta = await fastWriteRemoteFile(
      client,
      {
        append: options.append,
        cwd: options.cwd,
        mkdir: options.mkdir,
        path: rawPath,
      },
      payload,
      target.displayPath,
    );
    return {
      appended: meta.appended,
      bytes: meta.bytes,
      created: meta.created,
      lines,
      path: target.displayPath,
    };
  }

  const { fs, relPath, walkedMissingAncestors } = await openRemoteFsForTarget(client, target, {
    allowMissingAncestors: options.mkdir !== false,
    openFs: options.openFs,
    readOnly: false,
  });

  try {
    // When missing ancestor directories were walked, the target file cannot exist;
    // skip the extra `fs.exists` RTT on legacy Hands.
    const existed = walkedMissingAncestors ? false : await fs.exists(relPath);
    if (options.mkdir !== false && relPath.includes('/')) {
      const parentRel = path.posix.dirname(relPath);
      if (parentRel && parentRel !== '.') {
        await fs.mkdir(parentRel, { recursive: true });
      }
    }

    let payload: Uint8Array;
    if (options.append && existed) {
      const prev = await fs.readFile(relPath, { maxBytes: MAX_COPY_BYTES });
      const next =
        typeof options.content === 'string'
          ? Buffer.from(options.content, 'utf8')
          : Buffer.from(options.content);
      payload = Buffer.concat([Buffer.from(prev), next]);
    } else {
      payload =
        typeof options.content === 'string'
          ? Buffer.from(options.content, 'utf8')
          : Buffer.from(options.content);
    }

    await fs.writeFile(relPath, payload);

    return {
      appended: Boolean(options.append && existed),
      bytes: payload.byteLength,
      created: !existed,
      lines,
      path: target.displayPath,
    };
  } finally {
    fs.close();
  }
};

export interface RemoteCopyResult {
  bytes: number;
  direction: 'download' | 'upload';
  dst: string;
  src: string;
}

const REMOTE_PREFIX = 'remote:';

export const parseCopySpec = (
  src: string,
  dst: string,
): { direction: 'download' | 'upload'; localPath: string; remotePath: string } => {
  const srcRemote = src.startsWith(REMOTE_PREFIX);
  const dstRemote = dst.startsWith(REMOTE_PREFIX);
  if (srcRemote === dstRemote) {
    throw new Error(
      'Exactly one of <src> or <dst> must start with `remote:` (e.g. `lh device cp remote:foo.png ./foo.png` or `lh device cp ./foo.txt remote:foo.txt`).',
    );
  }
  if (srcRemote) {
    return {
      direction: 'download',
      localPath: dst,
      remotePath: src.slice(REMOTE_PREFIX.length),
    };
  }
  return {
    direction: 'upload',
    localPath: src,
    remotePath: dst.slice(REMOTE_PREFIX.length),
  };
};

/** Copies a file between the local machine and the remote device over RBEP `openRemoteFs`. */
export const copyRemoteFile = async (
  client: ClientSession,
  src: string,
  dst: string,
  options: { cwd?: string; openFs?: OpenRemoteFsFn } = {},
): Promise<RemoteCopyResult> => {
  const spec = parseCopySpec(src, dst);
  const target = resolveRemoteFsTarget(spec.remotePath, options.cwd);

  if (spec.direction === 'download') {
    if (supportsFastFs(client)) {
      const { stdout } = await fastReadRemoteFile(
        client,
        { cwd: options.cwd, maxBytes: MAX_COPY_BYTES, path: spec.remotePath },
        target.displayPath,
      );
      const resolvedLocal = path.resolve(spec.localPath);
      mkdirSync(path.dirname(resolvedLocal), { recursive: true });
      writeFileSync(resolvedLocal, stdout);
      return {
        bytes: stdout.byteLength,
        direction: 'download',
        dst: resolvedLocal,
        src: target.displayPath,
      };
    }

    const { fs, relPath } = await openRemoteFsForTarget(client, target, {
      openFs: options.openFs,
      readOnly: true,
    });
    try {
      const bytes = await fs.readFile(relPath, { maxBytes: MAX_COPY_BYTES });
      const resolvedLocal = path.resolve(spec.localPath);
      mkdirSync(path.dirname(resolvedLocal), { recursive: true });
      writeFileSync(resolvedLocal, bytes);
      return {
        bytes: bytes.byteLength,
        direction: 'download',
        dst: resolvedLocal,
        src: target.displayPath,
      };
    } finally {
      fs.close();
    }
  }

  const resolvedLocal = path.resolve(spec.localPath);
  const bytes = readFileSync(resolvedLocal);
  if (bytes.byteLength > MAX_COPY_BYTES) {
    throw new Error(
      `Local file "${resolvedLocal}" is ${bytes.byteLength} bytes, exceeding the ${MAX_COPY_BYTES}-byte limit.`,
    );
  }
  const written = await writeRemoteFile(client, spec.remotePath, {
    content: bytes,
    cwd: options.cwd,
    mkdir: true,
    openFs: options.openFs,
  });
  return {
    bytes: written.bytes,
    direction: 'upload',
    dst: written.path,
    src: resolvedLocal,
  };
};
