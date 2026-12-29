import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { type ClientSession, openRemoteFs, type RemoteFs } from 'boxide';

import { remotePathApiFor } from './remoteContextFs';

const DEFAULT_READ_LIMIT_LINES = 500;
const MAX_TEXT_READ_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_COPY_BYTES = 25 * 1024 * 1024;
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
): Promise<{ fs: RemoteFs; relPath: string }> => {
  const openFs = options.openFs ?? openRemoteFs;
  if (!target.mountRoot) {
    try {
      const fs = await openFs(client, '', { readOnly: options.readOnly });
      return { fs, relPath: target.relPath };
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
      return { fs, relPath: suffixParts.join('/') };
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

export const isBinaryBuffer = (bytes: Uint8Array): boolean => {
  const sampleLength = Math.min(bytes.length, 8192);
  for (let i = 0; i < sampleLength; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
};

export interface FormattedTextSlice {
  content: string;
  endLine: number;
  startLine: number;
  totalLines: number;
  truncated: boolean;
}

export const formatTextLines = (
  text: string,
  options: { limit?: number; offset?: number; raw?: boolean } = {},
): FormattedTextSlice => {
  const lines = text.length === 0 ? [] : text.split(/\r?\n/);
  // Drop trailing empty element from final newline so line count matches `wc -l`.
  if (lines.length > 0 && lines.at(-1) === '') lines.pop();
  const totalLines = lines.length;
  const startLine = Math.max(1, options.offset ?? 1);
  const limit = Math.max(1, options.limit ?? DEFAULT_READ_LIMIT_LINES);
  const startIdx = startLine - 1;
  const slice = lines.slice(startIdx, startIdx + limit);
  const endLine = slice.length > 0 ? startLine + slice.length - 1 : startLine - 1;
  const truncated = startIdx + slice.length < totalLines;

  if (options.raw) {
    return {
      content: slice.join('\n') + (slice.length > 0 ? '\n' : ''),
      endLine,
      startLine,
      totalLines,
      truncated,
    };
  }

  const width = Math.max(4, String(endLine).length);
  const numbered = slice.map((line, i) => `${String(startLine + i).padStart(width, ' ')}| ${line}`);
  return {
    content: numbered.join('\n') + (numbered.length > 0 ? '\n' : ''),
    endLine,
    startLine,
    totalLines,
    truncated,
  };
};

export interface RemoteReadItemResult {
  bytes: number;
  content?: string;
  endLine?: number;
  error?: string;
  kind: 'binary' | 'error' | 'image' | 'text';
  localImagePath?: string;
  path: string;
  startLine?: number;
  totalLines?: number;
  truncated?: boolean;
}

const defaultImageTempDir = (deviceId: string) =>
  path.join(os.tmpdir(), 'lobe-remote-images', deviceId.replaceAll(/[^\w-]/g, '_'));

const writeTempImage = (
  deviceId: string,
  displayPath: string,
  bytes: Uint8Array,
  imageDir?: string,
): string => {
  const dir = imageDir ?? defaultImageTempDir(deviceId);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const ext = path.extname(displayPath).toLowerCase() || '.img';
  const base = path
    .basename(displayPath, path.extname(displayPath))
    .replaceAll(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 48);
  const hash = createHash('sha256').update(displayPath).update(bytes).digest('hex').slice(0, 12);
  const outPath = path.join(dir, `${base || 'image'}-${hash}${ext}`);
  writeFileSync(outPath, bytes, { mode: 0o600 });
  return outPath;
};

/**
 * Batch-reads one or more remote files over a single RBEP `ClientSession`.
 * Images are materialized into a local temp path so native model image readers
 * can inspect them directly without extra commands.
 */
export const readRemoteFiles = async (
  client: ClientSession,
  paths: string[],
  options: {
    cwd?: string;
    deviceId: string;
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

      let opened: { fs: RemoteFs; relPath: string };
      try {
        opened = await openRemoteFsForTarget(client, target, {
          openFs: options.openFs,
          readOnly: true,
        });
      } catch (err) {
        return {
          bytes: 0,
          error: err instanceof Error ? err.message : String(err),
          kind: 'error',
          path: target.displayPath,
        };
      }

      try {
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

        const bytes = await opened.fs.readFile(opened.relPath, { maxBytes: MAX_TEXT_READ_BYTES });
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

/**
 * Produces a standard unified diff with 3 context lines for `before` -> `after`.
 * Uses prefix/suffix trimming + Myers-style / DP LCS on changed regions so typical
 * single-file edits stay fast and dependency-free.
 */
export const buildUnifiedDiff = (
  filePath: string,
  before: string,
  after: string,
  contextLines = 3,
): string => {
  if (before === after) return '';
  const splitLines = (s: string) => {
    if (!s) return [];
    const arr = s.split('\n');
    if (arr.at(-1) === '') arr.pop();
    return arr;
  };
  const a = splitLines(before);
  const b = splitLines(after);

  // Trim identical prefix & suffix to keep LCS table tiny for localized edits.
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  type Op = { kind: ' ' | '+' | '-'; line: string; newIdx: number; oldIdx: number };
  const ops: Op[] = [];

  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: ' ', line: a[i]!, newIdx: i + 1, oldIdx: i + 1 });
  }

  // Use DP LCS when middle section is small enough; otherwise emit coarse block diff.
  if (aMid.length * bMid.length <= 250_000) {
    const m = aMid.length;
    const n = bMid.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i]![j] =
          aMid[i] === bMid[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        ops.push({ kind: ' ', line: aMid[i]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        ops.push({ kind: '-', line: aMid[i]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
        i += 1;
      } else {
        ops.push({ kind: '+', line: bMid[j]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ kind: '-', line: aMid[i]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
      i += 1;
    }
    while (j < n) {
      ops.push({ kind: '+', line: bMid[j]!, newIdx: prefix + j + 1, oldIdx: prefix + i + 1 });
      j += 1;
    }
  } else {
    for (let i = 0; i < aMid.length; i += 1) {
      ops.push({ kind: '-', line: aMid[i]!, newIdx: prefix + 1, oldIdx: prefix + i + 1 });
    }
    for (let j = 0; j < bMid.length; j += 1) {
      ops.push({
        kind: '+',
        line: bMid[j]!,
        newIdx: prefix + j + 1,
        oldIdx: prefix + aMid.length + 1,
      });
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    const oldLine = a.length - suffix + s;
    const newLine = b.length - suffix + s;
    ops.push({ kind: ' ', line: a[oldLine]!, newIdx: newLine + 1, oldIdx: oldLine + 1 });
  }

  // Group changed ops into hunks with `contextLines` of surrounding context.
  const changedIndices = ops
    .map((op, idx) => (op.kind === ' ' ? -1 : idx))
    .filter((idx) => idx >= 0);
  if (changedIndices.length === 0) return '';

  const ranges: Array<[number, number]> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const last = ranges.at(-1);
    if (last && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  const out = [`--- a/${filePath}`, `+++ b/${filePath}`];
  for (const [start, end] of ranges) {
    const slice = ops.slice(start, end + 1);
    const oldCount = slice.filter((o) => o.kind !== '+').length;
    const newCount = slice.filter((o) => o.kind !== '-').length;
    const firstOld = slice.find((o) => o.kind !== '+')?.oldIdx ?? slice[0]!.oldIdx;
    const firstNew = slice.find((o) => o.kind !== '-')?.newIdx ?? slice[0]!.newIdx;
    const oldStart = oldCount === 0 ? Math.max(0, firstOld - 1) : firstOld;
    const newStart = newCount === 0 ? Math.max(0, firstNew - 1) : firstNew;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) {
      out.push(`${op.kind}${op.line}`);
    }
  }
  return `${out.join('\n')}\n`;
};

const findMatchLineNumbers = (content: string, needle: string): number[] => {
  const lines: number[] = [];
  let idx = content.indexOf(needle);
  while (idx !== -1) {
    let line = 1;
    for (let i = 0; i < idx; i += 1) {
      if (content.charCodeAt(i) === 10) line += 1;
    }
    lines.push(line);
    idx = content.indexOf(needle, idx + Math.max(1, needle.length));
  }
  return lines;
};

export interface RemoteEditResult {
  diff: string;
  dryRun: boolean;
  path: string;
  replacements: number;
}

/**
 * Exact search-and-replace edit on a remote file over RBEP `openRemoteFs`,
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
  const { fs, relPath } = await openRemoteFsForTarget(client, target, {
    openFs: options.openFs,
    readOnly: Boolean(options.dryRun),
  });

  try {
    const before = await fs.readFile(relPath, {
      encoding: 'utf8',
      maxBytes: MAX_TEXT_READ_BYTES,
    });
    const matchLines = findMatchLineNumbers(before, options.oldString);
    if (matchLines.length === 0) {
      throw new Error(`No match found for \`old\` text in "${target.displayPath}".`);
    }
    if (matchLines.length > 1 && !options.replaceAll) {
      throw new Error(
        `Found ${matchLines.length} matches in "${target.displayPath}" (at lines ${matchLines.join(', ')}). Provide more surrounding context or pass --all to replace every occurrence.`,
      );
    }

    const after = options.replaceAll
      ? before.split(options.oldString).join(options.newString)
      : before.replace(options.oldString, () => options.newString);

    if (!options.dryRun) {
      await fs.writeFile(relPath, after);
    }

    return {
      diff: buildUnifiedDiff(target.displayPath, before, after),
      dryRun: Boolean(options.dryRun),
      path: target.displayPath,
      replacements: options.replaceAll ? matchLines.length : 1,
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

/**
 * Writes (or appends) a file on the remote device over RBEP `openRemoteFs`,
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
  const { fs, relPath } = await openRemoteFsForTarget(client, target, {
    allowMissingAncestors: options.mkdir !== false,
    openFs: options.openFs,
    readOnly: false,
  });

  try {
    const existed = await fs.exists(relPath);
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
    const textForLines = typeof options.content === 'string' ? options.content : undefined;
    const lines =
      textForLines === undefined
        ? 0
        : textForLines.length === 0
          ? 0
          : textForLines.split('\n').length - (textForLines.endsWith('\n') ? 1 : 0);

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
