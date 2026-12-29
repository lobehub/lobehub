import { randomBytes } from 'node:crypto';
import fs, { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Refusal, StatusCode, type StreamContext, type StreamHandler } from 'boxide';

import type { AgentFilesInstruction, AgentFilesSkill } from './execAgentFiles';
import {
  decodeFastFsRequest,
  encodeFastFsJson,
  FAST_FS_EXTENSION,
  type FastFsContextRequest,
  type FastFsEditRequest,
  type FastFsEditStdinPayload,
  type FastFsReadRequest,
  type FastFsResponseMeta,
  type FastFsWriteRequest,
} from './fastFsProtocol';
import { parseFrontmatterFields, type RemoteAgentFilesViaFsResult } from './remoteContextFs';
import {
  applyExactEdit,
  DEFAULT_DIRECTORY_LIMIT,
  formatTextLines,
  isBinaryBuffer,
  MAX_COPY_BYTES,
  MAX_DIRECTORY_LIMIT,
  MAX_TEXT_READ_BYTES,
  type RemoteDirectoryEntry,
  sortDirectoryEntries,
} from './textOps';

const INSTRUCTION_FILENAMES = ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md'] as const;
const SKILL_SOURCE_PARTS: readonly [string, string][] = [
  ['.agents', 'skills'],
  ['.claude', 'skills'],
  ['.codex', 'skills'],
];
const MAX_CONTEXT_FILE_BYTES = 64 * 1024;
const MAX_ANCESTOR_DEPTH = 32;
const MAX_SKILLS_PER_SOURCE = 150;
const MAX_EDIT_STDIN_BYTES = MAX_TEXT_READ_BYTES * 2 + 64 * 1024;
const DEFAULT_FILE_MODE = 0o644;

class FastFsHostError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const isWithinRoot = (candidate: string, root: string): boolean => {
  const normCandidate = path.resolve(candidate);
  const normRoot = path.resolve(root);
  if (process.platform === 'win32') {
    const a = normCandidate.toLowerCase();
    const b = normRoot.toLowerCase();
    if (a === b) return true;
    const prefix = b.endsWith(path.sep) ? b : `${b}${path.sep}`;
    return a.startsWith(prefix);
  }
  if (normCandidate === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normCandidate.startsWith(prefix);
};

const canonicalizeRoots = (roots: string[]): string[] => {
  const out = new Set<string>();
  for (const root of roots) {
    if (!root) continue;
    const resolved = path.resolve(root);
    out.add(resolved);
    try {
      out.add(fs.realpathSync(resolved));
    } catch {
      // Root may not exist yet; keep resolved form.
    }
  }
  return [...out];
};

const expandHomeDir = (raw: string, homeDir: string): string => {
  if (raw === '~') return homeDir;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    const sub = raw.slice(2).replaceAll('\\', '/');
    const normalized = path.posix.normalize(sub || '.');
    if (normalized === '..' || normalized.startsWith('../')) {
      throw new FastFsHostError('EACCES', `Path "${raw}" escapes the remote home directory.`);
    }
    return normalized === '.' ? homeDir : path.resolve(homeDir, normalized);
  }
  return raw;
};

const resolveRawHostPath = (rawPath: string, cwd: string | undefined, homeDir: string): string => {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new FastFsHostError('EINVAL', 'Remote path cannot be empty or contain NUL bytes.');
  }
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return expandHomeDir(trimmed, homeDir);
  }
  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed);
  }
  if (cwd?.trim()) {
    const base = expandHomeDir(cwd.trim(), homeDir);
    return path.resolve(base, trimmed);
  }
  const normalized = path.posix.normalize(trimmed.replaceAll('\\', '/'));
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new FastFsHostError(
      'EACCES',
      `Relative path "${rawPath}" escapes remote home; pass an absolute path or set --cwd.`,
    );
  }
  return path.resolve(homeDir, trimmed);
};

/**
 * Verifies that `targetPath` (and any symlink target it resolves to, including
 * dangling symlinks) stays strictly within one of `canonicalRoots`.
 */
const assertConfinedPath = async (
  targetPath: string,
  canonicalRoots: string[],
): Promise<{ effectiveTarget: string; resolved: string }> => {
  const resolved = path.resolve(targetPath);

  // 1. Check nearest existing ancestor's realpath so missing leaf dirs cannot escape.
  let probe = resolved;
  let realAncestor: string | undefined;
  const pendingTail: string[] = [];
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      realAncestor = await fsp.realpath(probe);
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw new FastFsHostError(code || 'EIO', (err as Error).message);
      }
      const parent = path.dirname(probe);
      if (parent === probe) break;
      pendingTail.unshift(path.basename(probe));
      probe = parent;
    }
  }

  if (!realAncestor || !canonicalRoots.some((root) => isWithinRoot(realAncestor!, root))) {
    throw new FastFsHostError('EACCES', `${resolved} is not a served root`);
  }

  // 2. If the leaf itself is an existing symlink (including a dangling symlink),
  // resolve its destination and verify confinement so writes cannot follow symlinks out.
  try {
    const lstat = await fsp.lstat(resolved);
    if (lstat.isSymbolicLink()) {
      let realLeaf: string;
      try {
        realLeaf = await fsp.realpath(resolved);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new FastFsHostError(
            (err as NodeJS.ErrnoException).code || 'EIO',
            (err as Error).message,
          );
        }
        // Dangling symlink: resolve its link target relative to the symlink's real parent.
        const linkTarget = await fsp.readlink(resolved);
        const realParent = await fsp.realpath(path.dirname(resolved));
        const dest = path.resolve(realParent, linkTarget);
        const destCheck = await assertConfinedPath(dest, canonicalRoots);
        return { effectiveTarget: destCheck.effectiveTarget, resolved };
      }
      if (!canonicalRoots.some((root) => isWithinRoot(realLeaf, root))) {
        throw new FastFsHostError('EACCES', `${resolved} is not a served root`);
      }
      return { effectiveTarget: realLeaf, resolved };
    }
  } catch (err) {
    if (err instanceof FastFsHostError) throw err;
    if (
      (err as NodeJS.ErrnoException).code !== 'ENOENT' &&
      (err as NodeJS.ErrnoException).code !== 'ENOTDIR'
    ) {
      throw new FastFsHostError(
        (err as NodeJS.ErrnoException).code || 'EIO',
        (err as Error).message,
      );
    }
  }

  const effectiveTarget =
    pendingTail.length > 0 ? path.join(realAncestor, ...pendingTail) : realAncestor;
  if (!canonicalRoots.some((root) => isWithinRoot(effectiveTarget, root))) {
    throw new FastFsHostError('EACCES', `${resolved} is not a served root`);
  }
  return { effectiveTarget, resolved };
};

const sendChunkedStdout = async (context: StreamContext, data: Uint8Array): Promise<void> => {
  if (data.byteLength === 0) return;
  const maxChunk = Math.min(Math.max(4096, context.peerFrameLimit - 4096), 1024 * 1024);
  for (let offset = 0; offset < data.byteLength; offset += maxChunk) {
    const slice = data.subarray(offset, Math.min(offset + maxChunk, data.byteLength));
    await context.send({
      case: 'execOutput',
      value: { body: { case: 'stdout', value: slice } },
    });
  }
};

const finishWithMeta = async (
  context: StreamContext,
  meta: FastFsResponseMeta,
  stdout?: Uint8Array,
): Promise<void> => {
  if (stdout && stdout.byteLength > 0) {
    await sendChunkedStdout(context, stdout);
  }
  await context.send(
    {
      case: 'execOutput',
      value: {
        body: {
          case: 'exited',
          value: { status: { case: 'code', value: meta.ok ? 0 : 1 } },
        },
      },
    },
    { [FAST_FS_EXTENSION]: encodeFastFsJson(meta) },
  );
  context.close(StatusCode.OK);
};

const errorMetaOf = (err: unknown): FastFsResponseMeta => {
  if (err instanceof FastFsHostError) {
    return { code: err.code, message: err.message, ok: false };
  }
  const nodeErr = err as NodeJS.ErrnoException;
  return {
    code: typeof nodeErr?.code === 'string' ? nodeErr.code : 'EIO',
    message: err instanceof Error ? err.message : String(err),
    ok: false,
  };
};

const makeTempSiblingPath = (targetFile: string): string =>
  path.join(path.dirname(targetFile), `.lh-tmp-${process.pid}-${randomBytes(8).toString('hex')}`);

const writeBufferAtomically = async (
  targetFile: string,
  data: Uint8Array,
  mode: number,
): Promise<void> => {
  const tmpPath = makeTempSiblingPath(targetFile);
  let handle: fsp.FileHandle | undefined;
  try {
    handle = await fsp.open(tmpPath, 'wx', mode);
    await handle.writeFile(data);
    await handle.close();
    handle = undefined;
    await fsp.rename(tmpPath, targetFile);
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await fsp.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
};

const readLocalTextOrUndefined = async (
  filePath: string,
  canonicalRoots: string[],
): Promise<string | undefined> => {
  let handle: fsp.FileHandle | undefined;
  try {
    const { effectiveTarget } = await assertConfinedPath(filePath, canonicalRoots);
    handle = await fsp.open(effectiveTarget, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) return undefined;
    const toRead = Math.min(stat.size, MAX_CONTEXT_FILE_BYTES);
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const { bytesRead } = await handle.read(buf, offset, toRead - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return buf.subarray(0, offset).toString('utf8');
  } catch {
    return undefined;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
};

const scanLocalContextDir = async (dirPath: string, canonicalRoots: string[]) => {
  const hasGit = await fsp
    .stat(path.join(dirPath, '.git'))
    .then(() => true)
    .catch(() => false);

  const [instructionEntries, skillLists] = await Promise.all([
    Promise.all(
      INSTRUCTION_FILENAMES.map(async (filename): Promise<AgentFilesInstruction | undefined> => {
        const full = path.join(dirPath, filename);
        const content = await readLocalTextOrUndefined(full, canonicalRoots);
        if (content === undefined) return undefined;
        return { content, path: full, source: filename };
      }),
    ),
    Promise.all(
      SKILL_SOURCE_PARTS.map(async ([dotDir, skillsDir]): Promise<AgentFilesSkill[]> => {
        const sourceDir = path.join(dirPath, dotDir, skillsDir);
        let confinedSourceDir: string;
        try {
          confinedSourceDir = (await assertConfinedPath(sourceDir, canonicalRoots)).effectiveTarget;
        } catch {
          return [];
        }
        const entries = await fsp
          .readdir(confinedSourceDir, { withFileTypes: true })
          .catch(() => []);
        const limited = entries
          .filter(
            (entry) =>
              entry.name &&
              !entry.name.startsWith('.') &&
              (entry.isDirectory() || entry.isSymbolicLink()),
          )
          .slice(0, MAX_SKILLS_PER_SOURCE);

        const skills = await Promise.all(
          limited.map(async (entry): Promise<AgentFilesSkill | undefined> => {
            const skillFile = path.join(sourceDir, entry.name, 'SKILL.md');
            const raw = await readLocalTextOrUndefined(skillFile, canonicalRoots);
            if (raw === undefined) return undefined;
            const fields = parseFrontmatterFields(raw);
            const description = fields.description?.trim();
            if (!description || fields.disableModelInvocation) return undefined;
            return {
              description,
              name: fields.name || entry.name,
              path: skillFile,
            };
          }),
        );
        return skills.filter((s): s is AgentFilesSkill => Boolean(s));
      }),
    ),
  ]);

  return {
    hasGit,
    instructions: instructionEntries.filter((i): i is AgentFilesInstruction => Boolean(i)),
    skills: skillLists.flat(),
  };
};

export interface FastFsHostOptions {
  homeDir?: string;
  roots: string[];
}

/**
 * Hand-side handler for the `lobehub.fs-ops-v1` RBEP extension.
 * Executes `read`, `write`, `edit`, and `context` locally in 1 RTT while
 * strictly enforcing served-root confinement and atomic writes.
 */
export class FastFsHost {
  private readonly canonicalRoots: string[];
  private readonly homeDir: string;

  constructor(options: FastFsHostOptions) {
    this.canonicalRoots = canonicalizeRoots(options.roots);
    this.homeDir = path.resolve(options.homeDir ?? os.homedir());
  }

  open(rawRequest: Uint8Array, context: StreamContext): StreamHandler {
    const req = decodeFastFsRequest(rawRequest);
    if (!req) {
      throw new Refusal(StatusCode.INVALID, 'Invalid lobehub.fs-ops-v1 request payload');
    }

    switch (req.op) {
      case 'read': {
        return this.handleRead(req, context);
      }
      case 'write': {
        return this.handleWrite(req, context);
      }
      case 'edit': {
        return this.handleEdit(req, context);
      }
      case 'context': {
        return this.handleContext(req, context);
      }
    }
  }

  private handleRead(req: FastFsReadRequest, context: StreamContext): StreamHandler {
    let closed = false;
    void (async () => {
      try {
        if (req.maxBytes < 0 || req.maxBytes > MAX_COPY_BYTES) {
          throw new FastFsHostError('EINVAL', `Invalid maxBytes: ${req.maxBytes}`);
        }
        const rawResolved = resolveRawHostPath(req.path, req.cwd, this.homeDir);
        const { effectiveTarget, resolved } = await assertConfinedPath(
          rawResolved,
          this.canonicalRoots,
        );

        const targetStat = await fsp.stat(effectiveTarget);
        if (targetStat.isDirectory()) {
          if (!req.slice) {
            throw new FastFsHostError('EISDIR', `illegal operation on a directory: ${resolved}`);
          }
          const dirents = await fsp.readdir(effectiveTarget, { withFileTypes: true });
          const rawEntries: RemoteDirectoryEntry[] = dirents.map((d) => ({
            kind: d.isDirectory()
              ? 'dir'
              : d.isSymbolicLink()
                ? 'symlink'
                : d.isFile()
                  ? 'file'
                  : 'other',
            name: d.name,
          }));
          const sorted = sortDirectoryEntries(rawEntries);
          const totalEntries = sorted.length;
          const startIdx = Math.max(0, (req.slice.offset ?? 1) - 1);
          const limit = Math.min(
            MAX_DIRECTORY_LIMIT,
            Math.max(1, req.slice.limit ?? DEFAULT_DIRECTORY_LIMIT),
          );
          const sliced = sorted.slice(startIdx, startIdx + limit);
          const truncated = startIdx + sliced.length < totalEntries;
          const entriesWithSize = await Promise.all(
            sliced.map(async (entry): Promise<RemoteDirectoryEntry> => {
              if (entry.kind !== 'file') return entry;
              const size = await fsp
                .stat(path.join(effectiveTarget, entry.name))
                .then((s) => s.size)
                .catch(() => undefined);
              return size === undefined ? entry : { ...entry, size };
            }),
          );
          if (closed) return;
          const payload = Buffer.from(JSON.stringify(entriesWithSize), 'utf8');
          await finishWithMeta(
            context,
            {
              bytes: payload.byteLength,
              kind: 'directory',
              ok: true,
              op: 'read',
              resolvedPath: resolved,
              totalEntries,
              truncated,
            },
            payload,
          );
          return;
        }

        let handle: fsp.FileHandle | undefined;
        let bytes: Buffer;
        let fileSize = 0;
        try {
          handle = await fsp.open(effectiveTarget, 'r');
          const stat = await handle.stat();
          if (stat.isDirectory()) {
            throw new FastFsHostError('EISDIR', `illegal operation on a directory: ${resolved}`);
          }
          fileSize = stat.size;
          if (!req.slice && fileSize > req.maxBytes) {
            throw new FastFsHostError(
              'EFBIG',
              `File "${resolved}" is ${fileSize} bytes, exceeding the ${req.maxBytes}-byte limit.`,
            );
          }
          const toRead = Math.min(fileSize, req.maxBytes);
          bytes = Buffer.allocUnsafe(toRead);
          let offset = 0;
          while (offset < toRead) {
            const { bytesRead } = await handle.read(bytes, offset, toRead - offset, offset);
            if (bytesRead <= 0) break;
            offset += bytesRead;
          }
          if (offset < toRead) bytes = bytes.subarray(0, offset);
        } finally {
          if (handle) await handle.close().catch(() => {});
        }

        if (closed) return;

        if (req.slice) {
          if (req.slice.detectBinary && isBinaryBuffer(bytes)) {
            await finishWithMeta(context, {
              bytes: bytes.byteLength,
              kind: 'binary',
              ok: true,
              op: 'read',
              resolvedPath: resolved,
            });
            return;
          }
          const text = bytes.toString('utf8');
          const formatted = formatTextLines(text, {
            limit: req.slice.limit,
            offset: req.slice.offset,
            raw: req.slice.raw,
          });
          await finishWithMeta(
            context,
            {
              bytes: bytes.byteLength,
              endLine: formatted.endLine,
              kind: 'text',
              ok: true,
              op: 'read',
              resolvedPath: resolved,
              startLine: formatted.startLine,
              totalLines: formatted.totalLines,
              truncated: formatted.truncated || fileSize > req.maxBytes,
            },
            Buffer.from(formatted.content, 'utf8'),
          );
          return;
        }

        await finishWithMeta(
          context,
          {
            bytes: bytes.byteLength,
            kind: 'raw',
            ok: true,
            op: 'read',
            resolvedPath: resolved,
          },
          bytes,
        );
      } catch (err) {
        if (!closed) {
          await finishWithMeta(context, errorMetaOf(err)).catch(() => {});
        }
      }
    })();

    return {
      closed: () => {
        closed = true;
      },
      frame: () => {},
    };
  }

  private handleWrite(req: FastFsWriteRequest, context: StreamContext): StreamHandler {
    if (req.expectedBytes < 0 || req.expectedBytes > MAX_COPY_BYTES) {
      throw new Refusal(
        StatusCode.INVALID,
        `expectedBytes (${req.expectedBytes}) exceeds limit (${MAX_COPY_BYTES})`,
      );
    }

    let closed = false;
    let finished = false;
    let handle: fsp.FileHandle | undefined;
    let tmpPath: string | undefined;
    let effectiveTarget = '';
    let resolved = '';
    let existed = false;
    let existingSize = 0;
    let writtenBytes = 0;
    let writeError: unknown;

    const cleanup = async () => {
      const h = handle;
      handle = undefined;
      if (h) await h.close().catch(() => {});
      const t = tmpPath;
      tmpPath = undefined;
      if (t) await fsp.rm(t, { force: true }).catch(() => {});
    };

    const ensureOpened = async () => {
      if (handle || writeError) return;
      const rawResolved = resolveRawHostPath(req.path, req.cwd, this.homeDir);
      const confined = await assertConfinedPath(rawResolved, this.canonicalRoots);
      effectiveTarget = confined.effectiveTarget;
      resolved = confined.resolved;

      if (req.mkdir !== false) {
        await fsp.mkdir(path.dirname(effectiveTarget), { recursive: true });
        // Re-verify after mkdir in case an intermediate component changed.
        const rechecked = await assertConfinedPath(rawResolved, this.canonicalRoots);
        effectiveTarget = rechecked.effectiveTarget;
      }

      let existingMode = req.mode ?? DEFAULT_FILE_MODE;
      try {
        const stat = await fsp.stat(effectiveTarget);
        if (stat.isDirectory()) {
          throw new FastFsHostError('EISDIR', `illegal operation on a directory: ${resolved}`);
        }
        existed = true;
        existingSize = stat.size;
        existingMode = stat.mode & 0o777;
      } catch (err) {
        if (err instanceof FastFsHostError) throw err;
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }

      if (req.append) {
        handle = await fsp.open(effectiveTarget, 'a', existingMode);
      } else {
        tmpPath = makeTempSiblingPath(effectiveTarget);
        handle = await fsp.open(tmpPath, 'wx', existingMode);
      }
    };

    // Strict promise chain guarantees incoming chunks hit disk in arrival order.
    let chain: Promise<void> = Promise.resolve();

    const enqueue = (fn: () => Promise<void>) => {
      chain = chain
        .then(async () => {
          if (closed || finished || writeError) return;
          await fn();
        })
        .catch((err) => {
          if (!writeError) writeError = err;
        });
    };

    const finalize = () => {
      chain = chain.then(async () => {
        if (closed || finished) {
          await cleanup();
          return;
        }
        finished = true;
        try {
          if (!writeError) {
            await ensureOpened();
          }
          if (writeError) throw writeError;
          if (writtenBytes !== req.expectedBytes) {
            throw new FastFsHostError(
              'EIO',
              `Truncated write stream: expected ${req.expectedBytes} bytes, received ${writtenBytes}.`,
            );
          }

          const h = handle;
          handle = undefined;
          if (h) await h.close();

          if (!req.append && tmpPath) {
            const src = tmpPath;
            tmpPath = undefined;
            await fsp.rename(src, effectiveTarget);
          }

          const finalBytes = req.append ? existingSize + writtenBytes : writtenBytes;
          await finishWithMeta(context, {
            appended: Boolean(req.append && existed),
            bytes: finalBytes,
            created: !existed,
            ok: true,
            op: 'write',
            resolvedPath: resolved,
          });
        } catch (err) {
          await cleanup();
          if (!closed) {
            await finishWithMeta(context, errorMetaOf(err)).catch(() => {});
          }
        }
      });
    };

    return {
      closed: () => {
        closed = true;
        chain = chain.then(() => cleanup());
      },
      frame: (frame) => {
        if (frame.body.case !== 'execInput') return;
        const input = frame.body.value.body;
        if (input.case === 'stdin') {
          const chunk = Buffer.from(input.value);
          enqueue(async () => {
            await ensureOpened();
            writtenBytes += chunk.byteLength;
            if (writtenBytes > MAX_COPY_BYTES || writtenBytes > req.expectedBytes) {
              throw new FastFsHostError(
                'EFBIG',
                `Write payload exceeded expectedBytes (${req.expectedBytes}).`,
              );
            }
            if (chunk.byteLength > 0 && handle) {
              await handle.write(chunk, 0, chunk.byteLength);
            }
          });
        } else if (input.case === 'stdinEof') {
          finalize();
        }
      },
    };
  }

  private handleEdit(req: FastFsEditRequest, context: StreamContext): StreamHandler {
    let closed = false;
    let finished = false;
    const chunks: Buffer[] = [];
    let stdinBytes = 0;
    let overflowError: Error | undefined;

    const finalize = () => {
      if (closed || finished) return;
      finished = true;
      void (async () => {
        try {
          if (overflowError) throw overflowError;
          const payload = JSON.parse(
            Buffer.concat(chunks).toString('utf8'),
          ) as Partial<FastFsEditStdinPayload>;
          if (typeof payload?.oldString !== 'string' || typeof payload?.newString !== 'string') {
            throw new FastFsHostError('EINVAL', 'Edit payload requires oldString and newString.');
          }

          const maxBytes = req.maxBytes ?? MAX_TEXT_READ_BYTES;
          const rawResolved = resolveRawHostPath(req.path, req.cwd, this.homeDir);
          const { effectiveTarget, resolved } = await assertConfinedPath(
            rawResolved,
            this.canonicalRoots,
          );

          const stat = await fsp.stat(effectiveTarget);
          if (stat.isDirectory()) {
            throw new FastFsHostError('EISDIR', `illegal operation on a directory: ${resolved}`);
          }
          if (stat.size > maxBytes) {
            throw new FastFsHostError(
              'EFBIG',
              `File "${resolved}" is ${stat.size} bytes, exceeding the ${maxBytes}-byte edit limit.`,
            );
          }

          const before = await fsp.readFile(effectiveTarget, 'utf8');
          const displayPath = req.displayPath || resolved;
          const edited = applyExactEdit(displayPath, before, {
            newString: payload.newString,
            oldString: payload.oldString,
            replaceAll: req.replaceAll,
          });

          if (!req.dryRun) {
            await writeBufferAtomically(
              effectiveTarget,
              Buffer.from(edited.after, 'utf8'),
              stat.mode & 0o777,
            );
          }

          if (closed) return;
          await finishWithMeta(
            context,
            {
              dryRun: Boolean(req.dryRun),
              ok: true,
              op: 'edit',
              replacements: edited.replacements,
              resolvedPath: resolved,
            },
            Buffer.from(edited.diff, 'utf8'),
          );
        } catch (err) {
          if (!closed) {
            await finishWithMeta(context, errorMetaOf(err)).catch(() => {});
          }
        }
      })();
    };

    return {
      closed: () => {
        closed = true;
      },
      frame: (frame) => {
        if (frame.body.case !== 'execInput') return;
        const input = frame.body.value.body;
        if (input.case === 'stdin') {
          stdinBytes += input.value.byteLength;
          if (stdinBytes > MAX_EDIT_STDIN_BYTES) {
            overflowError = new FastFsHostError('EFBIG', 'Edit request payload too large.');
            return;
          }
          chunks.push(Buffer.from(input.value));
        } else if (input.case === 'stdinEof') {
          finalize();
        }
      },
    };
  }

  private handleContext(req: FastFsContextRequest, context: StreamContext): StreamHandler {
    let closed = false;
    void (async () => {
      try {
        const startRaw = req.path?.trim()
          ? resolveRawHostPath(req.path, undefined, this.homeDir)
          : this.homeDir;

        const scanned: Array<{
          dir: string;
          result: Awaited<ReturnType<typeof scanLocalContextDir>>;
        }> = [];
        let current = path.resolve(startRaw);

        for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
          let confinedDir: string;
          try {
            const confined = await assertConfinedPath(current, this.canonicalRoots);
            const stat = await fsp.stat(confined.effectiveTarget);
            if (!stat.isDirectory()) break;
            confinedDir = confined.resolved;
          } catch {
            break;
          }

          const result = await scanLocalContextDir(confinedDir, this.canonicalRoots);
          scanned.push({ dir: req.path?.trim() ? confinedDir : '.', result });
          if (result.hasGit || !req.path?.trim()) break;

          const parent = path.dirname(current);
          if (parent === current) break;
          current = parent;
        }

        const instructions = [...scanned].reverse().flatMap((entry) => entry.result.instructions);
        const seenSkillNames = new Set<string>();
        const skills: AgentFilesSkill[] = [];
        for (const entry of scanned) {
          for (const skill of entry.result.skills) {
            if (seenSkillNames.has(skill.name)) continue;
            seenSkillNames.add(skill.name);
            skills.push(skill);
          }
        }
        skills.sort((a, b) => a.name.localeCompare(b.name));

        const payload: RemoteAgentFilesViaFsResult = {
          dirs: scanned.map((entry) => entry.dir),
          instructions,
          method: 'rbep-openFs',
          skills,
        };

        if (closed) return;
        await finishWithMeta(context, { ok: true, op: 'context' }, encodeFastFsJson(payload));
      } catch (err) {
        if (!closed) {
          await finishWithMeta(context, errorMetaOf(err)).catch(() => {});
        }
      }
    })();

    return {
      closed: () => {
        closed = true;
      },
      frame: () => {},
    };
  }
}
