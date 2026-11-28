import { randomBytes } from 'node:crypto';
import { type BigIntStats, constants, promises as fsp, realpathSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { create, type MessageInitShape } from '@bufbuild/protobuf';

import { Errno, errnoOf, FsFailure } from './errno';
import {
  type FsAttr,
  FsAttrSchema,
  type FsDirEntry,
  FsDirEntrySchema,
  FsFileType,
  FsLockMode,
  type FsMount,
  type FsRequest,
  FsResponseSchema,
} from './generated/rbep/v1/fs_pb';
import { type Frame, StatusCode } from './generated/rbep/v1/session_pb';
import { Refusal, type StreamContext, type StreamHandler } from './session';

type Response = MessageInitShape<typeof FsResponseSchema>['body'];

/** How long a client may cache an attribute (spec §6.2, `FsAttr.valid_ms`). */
const ATTR_VALID_MS = 1000;
/** Room left in a frame for everything but the payload of a read or a listing. */
const FRAME_OVERHEAD = 4096;
const SEP = Buffer.from('/');

const IS_WINDOWS = process.platform === 'win32';

export interface FsHostOptions {
  /** Decides which roots the server serves; returns the host path or throws a `Refusal`. */
  resolveRoot: (root: Uint8Array, readOnly: boolean) => string;
  /** How long a dropped mount stays resumable (`fs.resume`); 0 disables it. */
  resumeMs: number;
}

/**
 * Resolves a requested mount root against a list of allowed host roots using
 * canonical real paths so symlinks cannot escape an allowed root.
 */
export const createRootResolver = (allowedRoots: string[]): FsHostOptions['resolveRoot'] => {
  const canonicalRoots = allowedRoots.map((r) => {
    const resolved = path.resolve(r);
    try {
      return realpathSync(resolved);
    } catch {
      return resolved;
    }
  });
  return (bytes) => {
    const requested = Buffer.from(bytes).toString() || canonicalRoots[0];
    const resolved = path.resolve(requested);
    let canonical: string;
    try {
      canonical = realpathSync(resolved);
    } catch {
      throw new Refusal(StatusCode.NOT_FOUND, `${resolved} does not exist`);
    }
    const allowed = canonicalRoots.some(
      (root) => canonical === root || canonical.startsWith(root + path.sep),
    );
    if (!allowed) throw new Refusal(StatusCode.PERMISSION, `${canonical} is not a served root`);
    return canonical;
  };
};

/**
 * Probes whether `dir` resides on a case-sensitive filesystem without mutating
 * the directory (safe on read-only mounts).
 */
const isPathCaseSensitive = async (dir: string, dirStat: BigIntStats): Promise<boolean> => {
  if (IS_WINDOWS) return false;
  const base = path.basename(dir);
  const flipped = [...base]
    .map((ch) => {
      if (ch >= 'a' && ch <= 'z') return ch.toUpperCase();
      if (ch >= 'A' && ch <= 'Z') return ch.toLowerCase();
      return ch;
    })
    .join('');
  if (flipped !== base) {
    try {
      const alt = await fsp.lstat(path.join(path.dirname(dir), flipped), { bigint: true });
      if (alt.dev === dirStat.dev && alt.ino === dirStat.ino) return false;
      return true;
    } catch {
      return true;
    }
  }
  return process.platform === 'linux';
};

/** The file capabilities this implementation can grant on this host (spec §7). */
export const fsCapabilities = (): string[] => {
  const caps = ['fs', 'fs.write', 'fs.prefetch-tree', 'fs.resume'];
  if (!IS_WINDOWS) {
    // NOTICE: Node's `fs` has no openat2/O_PATH, so confinement is by path
    // and no-follow opens only; `fs.strict-root` is never granted (spec §6.2).
    caps.push(
      'fs.symlink',
      'fs.symlink-dangling',
      'fs.link',
      'fs.mode-bits',
      'fs.case-sensitive',
      'fs.unlink-open',
      'fs.rename-replace-open',
    );
    if (process.getuid?.() === 0) caps.push('fs.ownership');
  }
  // TODO(executor-windows-fs): Windows servers need U+F000 name mapping and
  // reserved-name refusal (spec §6.2) before they grant more than the core.
  // TODO(executor-fs-locks): `fs.locks` needs byte-range locks, which Node's
  // `fs` does not expose; revisit with a native helper.
  return caps;
};

interface Node {
  ino: bigint;
  key: string;
  nlookup: number;
  /** The host path of the name it was last looked up by. */
  path: Buffer;
}

/**
 * One mount: its inodes and handles. It outlives a stream for `resume_ms`
 * when the client asked for `fs.resume`.
 */
class Mount {
  readonly generation = BigInt(Date.now());
  readonly token = randomBytes(16);
  private readonly byIno = new Map<bigint, Node>();
  private readonly byKey = new Map<string, Node>();
  private readonly handles = new Map<bigint, FileHandle>();
  private nextIno = 2n;
  private nextFh = 1n;
  expiry?: NodeJS.Timeout;

  constructor(
    readonly root: Buffer,
    readonly readOnly: boolean,
    rootStat: BigIntStats,
  ) {
    const node = { ino: 1n, key: keyOf(rootStat), nlookup: 1, path: root };
    this.byIno.set(1n, node);
    this.byKey.set(node.key, node);
  }

  node(ino: bigint): Node {
    const node = this.byIno.get(ino);
    if (!node) throw new FsFailure(Errno.ESTALE, `unknown inode ${ino}`);
    return node;
  }

  /** Registers a name found under `parent` and counts one lookup (spec §6.2: inode identity). */
  remember(path: Buffer, stat: BigIntStats): Node {
    const key = keyOf(stat);
    let node = this.byKey.get(key);
    if (node) {
      node.path = path;
      node.nlookup += 1;
      return node;
    }
    node = { ino: this.nextIno, key, nlookup: 1, path };
    this.nextIno += 1n;
    this.byIno.set(node.ino, node);
    this.byKey.set(key, node);
    return node;
  }

  forget(ino: bigint, count: number) {
    const node = this.byIno.get(ino);
    if (!node || ino === 1n) return;
    node.nlookup -= count;
    if (node.nlookup <= 0) {
      this.byIno.delete(ino);
      if (this.byKey.get(node.key) === node) this.byKey.delete(node.key);
    }
  }

  /** Rewrites the paths of a renamed entry and everything under it. */
  renamed(from: Buffer, to: Buffer) {
    for (const node of this.byIno.values()) {
      if (node.path.equals(from)) {
        node.path = to;
      } else if (isUnder(node.path, from)) {
        node.path = Buffer.concat([to, node.path.subarray(from.length)]);
      }
    }
  }

  handle(fh: bigint): FileHandle {
    const handle = this.handles.get(fh);
    if (!handle) throw new FsFailure(Errno.EBADF, `unknown handle ${fh}`);
    return handle;
  }

  addHandle(handle: FileHandle): bigint {
    const fh = this.nextFh;
    this.nextFh += 1n;
    this.handles.set(fh, handle);
    return fh;
  }

  async release(fh: bigint) {
    const handle = this.handles.get(fh);
    if (!handle) throw new FsFailure(Errno.EBADF, `unknown handle ${fh}`);
    this.handles.delete(fh);
    await handle.close();
  }

  async close() {
    const handles = [...this.handles.values()];
    this.handles.clear();
    await Promise.allSettled(handles.map((h) => h.close()));
  }
}

/** File streams for one server: mounts, including those kept for `fs.resume`. */
export class FsHost {
  private readonly resumable = new Map<string, Mount>();

  constructor(private readonly options: FsHostOptions) {}

  open(mount: FsMount, context: StreamContext): StreamHandler {
    if (!context.granted.has('fs')) throw new Refusal(StatusCode.UNSUPPORTED, 'fs was not granted');
    const writable = !mount.readOnly;
    if (writable && !context.granted.has('fs.write')) {
      throw new Refusal(StatusCode.PERMISSION, 'fs.write was not granted');
    }
    const stream = new FsStream(this, context);
    void stream.mount(mount);
    return stream;
  }

  async attach(
    mount: FsMount,
    context: StreamContext,
  ): Promise<{ mount: Mount; resumed: boolean }> {
    if (mount.resume.length > 0 && context.granted.has('fs.resume')) {
      const key = Buffer.from(mount.resume).toString('hex');
      const kept = this.resumable.get(key);
      if (kept) {
        this.resumable.delete(key);
        clearTimeout(kept.expiry);
        return { mount: kept, resumed: true };
      }
    }
    const hostRoot = this.options.resolveRoot(mount.root, mount.readOnly);
    const stat = await fsp.lstat(hostRoot, { bigint: true });
    if (!stat.isDirectory()) throw new FsFailure(Errno.ENOTDIR, 'the root is not a directory');
    return { mount: new Mount(Buffer.from(hostRoot), mount.readOnly, stat), resumed: false };
  }

  /** The stream dropped: keep the mount for `resume_ms` if it may be resumed. */
  detach(mount: Mount, resumable: boolean) {
    if (!resumable || this.options.resumeMs <= 0) {
      void mount.close();
      return;
    }
    const key = mount.token.toString('hex');
    this.resumable.set(key, mount);
    mount.expiry = setTimeout(() => {
      this.resumable.delete(key);
      void mount.close();
    }, this.options.resumeMs);
    mount.expiry.unref?.();
  }

  get resumeMs() {
    return this.options.resumeMs;
  }
}

class FsStream implements StreamHandler {
  private current?: Mount;
  private readonly queued: FsRequest[] = [];
  private ended = false;

  constructor(
    private readonly host: FsHost,
    private readonly context: StreamContext,
  ) {}

  /**
   * A read's reply goes to the client and a write's request comes to this
   * server, so the largest of either fits both frame limits (spec §6.1).
   */
  private get maxIo() {
    return Math.min(this.context.peerFrameLimit, this.context.ownFrameLimit) - FRAME_OVERHEAD;
  }

  async mount(request: FsMount) {
    try {
      const { mount, resumed } = await this.host.attach(request, this.context);
      if (this.ended) {
        this.host.detach(mount, this.context.granted.has('fs.resume'));
        return;
      }
      this.current = mount;
      const rootStat = await fsp.lstat(mount.root, { bigint: true });
      const rootAttr = attrOf(1n, rootStat);
      const caseSensitive = await isPathCaseSensitive(mount.root.toString(), rootStat);
      const granted = [...this.context.granted].filter(
        (c) => c.startsWith('fs.') && (c !== 'fs.case-sensitive' || caseSensitive),
      );
      const canResume = this.context.granted.has('fs.resume') && this.host.resumeMs > 0;
      await this.respond(0n, {
        case: 'mounted',
        value: {
          capabilities: granted,
          generation: mount.generation,
          lockMode: FsLockMode.LOCAL,
          maxIoBytes: this.maxIo,
          readOnly: mount.readOnly,
          resume: canResume ? mount.token : new Uint8Array(),
          resumeMs: canResume ? this.host.resumeMs : 0,
          resumed,
          root: rootAttr,
        },
      });
      for (const request of this.queued.splice(0)) void this.serve(request);
    } catch (error) {
      this.context.close(
        error instanceof Refusal ? error.code : StatusCode.NOT_FOUND,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  frame(frame: Frame) {
    if (frame.body.case !== 'fsRequest') {
      this.context.close(
        StatusCode.INVALID,
        `unexpected ${frame.body.case ?? 'empty'} frame on a file stream`,
      );
      return;
    }
    if (!this.current) {
      this.queued.push(frame.body.value);
      return;
    }
    void this.serve(frame.body.value);
  }

  closed() {
    this.ended = true;
    if (this.current) this.host.detach(this.current, this.context.granted.has('fs.resume'));
    this.current = undefined;
  }

  private async respond(id: bigint, body: Response) {
    try {
      await this.context.send({
        case: 'fsResponse',
        value: create(FsResponseSchema, { body, id }),
      });
    } catch {
      // The stream or the session ended while the response waited for credit.
    }
  }

  private async serve(request: FsRequest) {
    const mount = this.current;
    if (!mount) return;
    let body: Response | undefined;
    try {
      body = await this.handle(mount, request);
    } catch (error) {
      body = {
        case: 'error',
        value: {
          errno: errnoOf(error),
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
    // `forget` has no reply.
    if (body) await this.respond(request.id, body);
  }

  private need(capability: string) {
    if (!this.context.granted.has(capability)) {
      throw new FsFailure(Errno.ENOSYS, `${capability} was not granted`);
    }
  }

  private writable(mount: Mount) {
    if (mount.readOnly) throw new FsFailure(Errno.EROFS, 'the mount is read-only');
  }

  private async entry(mount: Mount, path: Buffer) {
    const stat = await fsp.lstat(path, { bigint: true });
    const node = mount.remember(path, stat);
    return { attr: attrOf(node.ino, stat), generation: mount.generation };
  }

  private async handle(mount: Mount, request: FsRequest): Promise<Response | undefined> {
    const { body } = request;
    switch (body.case) {
      case 'lookup': {
        const path = await childPath(mount, body.value.parent, body.value.name);
        return { case: 'entry', value: await this.entry(mount, path) };
      }
      case 'getattr': {
        const node = mount.node(body.value.ino);
        const stat =
          body.value.fh === undefined
            ? await fsp.lstat(node.path, { bigint: true })
            : await mount.handle(body.value.fh).stat({ bigint: true });
        return { case: 'attr', value: { attr: attrOf(node.ino, stat) } };
      }
      case 'setattr': {
        this.writable(mount);
        const request = body.value;
        const node = mount.node(request.ino);
        const handle = request.fh === undefined ? undefined : mount.handle(request.fh);
        if (request.uid !== undefined || request.gid !== undefined) {
          this.need('fs.ownership');
          const stat = await fsp.lstat(node.path);
          await fsp.lchown(node.path, request.uid ?? stat.uid, request.gid ?? stat.gid);
        }
        if (request.mode !== undefined) {
          // Without `fs.mode-bits` only the write bits survive; the reply says so.
          await (handle
            ? handle.chmod(request.mode & 0o7777)
            : fsp.chmod(node.path, request.mode & 0o7777));
        }
        if (request.size !== undefined) {
          await (handle
            ? handle.truncate(Number(request.size))
            : fsp.truncate(node.path, Number(request.size)));
        }
        if (request.atimeSec !== undefined || request.mtimeSec !== undefined) {
          const stat = await fsp.lstat(node.path, { bigint: true });
          const atime =
            request.atimeSec === undefined
              ? seconds(stat.atimeNs)
              : time(request.atimeSec, request.atimeNsec);
          const mtime =
            request.mtimeSec === undefined
              ? seconds(stat.mtimeNs)
              : time(request.mtimeSec, request.mtimeNsec);
          await fsp.lutimes(node.path, atime, mtime);
        }
        return {
          case: 'attr',
          value: { attr: attrOf(node.ino, await fsp.lstat(node.path, { bigint: true })) },
        };
      }
      case 'readdirplus': {
        const node = mount.node(body.value.ino);
        const { entries, eof } = await this.list(
          mount,
          node,
          Number(body.value.offset),
          body.value.maxEntries,
          this.maxIo,
        );
        return { case: 'readdirplus', value: { entries, eof } };
      }
      case 'open': {
        const node = mount.node(body.value.ino);
        const flags = hostOpenFlags(body.value.flags, body.value.writeback);
        if (flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_TRUNC))
          this.writable(mount);
        const handle = await fsp.open(node.path, flags);
        return { case: 'opened', value: { fh: mount.addHandle(handle), openFlags: 0 } };
      }
      case 'read': {
        const size = body.value.size;
        if (size > this.maxIo)
          throw new FsFailure(Errno.EINVAL, `read of ${size} exceeds max_io_bytes`);
        const handle = mount.handle(body.value.fh);
        // Spec §6.1: every byte asked for unless the file ends first.
        const buffer = Buffer.alloc(size);
        let filled = 0;
        let position = Number(body.value.offset);
        while (filled < size) {
          const { bytesRead } = await handle.read(buffer, filled, size - filled, position);
          if (bytesRead === 0) break;
          filled += bytesRead;
          position += bytesRead;
        }
        return { case: 'data', value: { data: buffer.subarray(0, filled), eof: filled < size } };
      }
      case 'write': {
        this.writable(mount);
        const data = body.value.data;
        if (data.length > this.maxIo)
          throw new FsFailure(Errno.EINVAL, 'write exceeds max_io_bytes');
        const handle = mount.handle(body.value.fh);
        let written = 0;
        while (written < data.length) {
          const { bytesWritten } = await handle.write(
            data,
            written,
            data.length - written,
            Number(body.value.offset) + written,
          );
          written += bytesWritten;
        }
        return { case: 'written', value: { written } };
      }
      case 'flush': {
        mount.handle(body.value.fh);
        return { case: 'ok', value: {} };
      }
      case 'fsync': {
        const handle = mount.handle(body.value.fh);
        await (body.value.datasync ? handle.datasync() : handle.sync());
        return { case: 'ok', value: {} };
      }
      case 'release': {
        await mount.release(body.value.fh);
        return { case: 'ok', value: {} };
      }
      case 'create': {
        this.writable(mount);
        const path = await childPath(mount, body.value.parent, body.value.name);
        const flags = hostOpenFlags(body.value.flags, body.value.writeback) | constants.O_CREAT;
        const handle = await fsp.open(path, flags, body.value.mode & 0o7777);
        const fh = mount.addHandle(handle);
        const { attr, generation } = await this.entry(mount, path);
        return { case: 'created', value: { attr, fh, generation, openFlags: 0 } };
      }
      case 'mkdir': {
        this.writable(mount);
        const path = await childPath(mount, body.value.parent, body.value.name);
        await fsp.mkdir(path, body.value.mode & 0o7777);
        return { case: 'entry', value: await this.entry(mount, path) };
      }
      case 'unlink': {
        this.writable(mount);
        await fsp.unlink(await childPath(mount, body.value.parent, body.value.name));
        return { case: 'ok', value: {} };
      }
      case 'rmdir': {
        this.writable(mount);
        await fsp.rmdir(await childPath(mount, body.value.parent, body.value.name));
        return { case: 'ok', value: {} };
      }
      case 'rename': {
        this.writable(mount);
        const from = await childPath(mount, body.value.parent, body.value.name);
        const to = await childPath(mount, body.value.newParent, body.value.newName);
        await renameWithFlags(from, to, body.value.flags);
        mount.renamed(from, to);
        return { case: 'ok', value: {} };
      }
      case 'symlink': {
        this.need('fs.symlink');
        this.writable(mount);
        const path = await childPath(mount, body.value.parent, body.value.name);
        await fsp.symlink(Buffer.from(body.value.linkTarget), path);
        return { case: 'entry', value: await this.entry(mount, path) };
      }
      case 'readlink': {
        this.need('fs.symlink');
        const node = mount.node(body.value.ino);
        const target = await fsp.readlink(node.path, { encoding: 'buffer' });
        return { case: 'linkTarget', value: { target } };
      }
      case 'link': {
        this.need('fs.link');
        this.writable(mount);
        const node = mount.node(body.value.ino);
        const path = await childPath(mount, body.value.newParent, body.value.newName);
        await fsp.link(node.path, path);
        return { case: 'entry', value: await this.entry(mount, path) };
      }
      case 'statfs': {
        const node = mount.node(body.value.ino);
        const stat = await fsp.statfs(node.path.toString(), { bigint: true });
        return {
          case: 'statfs',
          value: {
            bavail: stat.bavail,
            bfree: stat.bfree,
            blocks: stat.blocks,
            bsize: Number(stat.bsize),
            ffree: stat.ffree,
            files: stat.files,
            frsize: Number(stat.bsize),
            // NOTICE: Node's statfs has no name length; 255 is Linux's NAME_MAX.
            namelen: 255,
          },
        };
      }
      case 'forget': {
        for (const item of body.value.items) mount.forget(item.ino, Number(item.nlookup));
        return undefined;
      }
      case 'prefetchTree': {
        this.need('fs.prefetch-tree');
        return { case: 'prefetchTree', value: await this.prefetch(mount, body.value) };
      }
      case 'getlock':
      case 'setlock': {
        throw new FsFailure(Errno.ENOSYS, 'fs.locks is not supported');
      }
      case 'createAndWrite': {
        throw new FsFailure(Errno.ENOSYS, 'fs.compound is not supported');
      }
      default: {
        throw new FsFailure(Errno.ENOSYS, `unknown request ${body.case ?? 'empty'}`);
      }
    }
  }

  /**
   * Lists a directory from `offset`, sorted by name, up to `maxEntries` and
   * `budget` encoded bytes (spec §6.2: paging).
   */
  private async list(mount: Mount, node: Node, offset: number, maxEntries: number, budget: number) {
    const names = (await fsp.readdir(node.path, { encoding: 'buffer' })).sort(Buffer.compare);
    const entries: FsDirEntry[] = [];
    let used = 0;
    let index = offset;
    while (index < names.length && entries.length < (maxEntries || Number.MAX_SAFE_INTEGER)) {
      const name = names[index];
      const path = Buffer.concat([node.path, SEP, name]);
      let stat: BigIntStats;
      try {
        stat = await fsp.lstat(path, { bigint: true });
      } catch (error) {
        // A name that went away between readdir and lstat is skipped.
        if (errnoOf(error) === Errno.ENOENT || errnoOf(error) === Errno.EACCES) {
          index += 1;
          continue;
        }
        throw error;
      }
      const cost = name.length + 128;
      if (entries.length > 0 && used + cost > budget) break;
      const child = mount.remember(path, stat);
      index += 1;
      used += cost;
      entries.push(
        create(FsDirEntrySchema, {
          attr: attrOf(child.ino, stat),
          generation: mount.generation,
          ino: child.ino,
          name,
          offset: BigInt(index),
        }),
      );
    }
    return { entries, eof: index >= names.length };
  }

  private async prefetch(
    mount: Mount,
    request: { ino: bigint; maxDepth: number; maxDirs: number; skipNames: Uint8Array[] },
  ) {
    const skip = new Set(request.skipNames.map((n) => Buffer.from(n).toString('hex')));
    const dirs: { ino: bigint; entries: FsDirEntry[] }[] = [];
    const unvisited: bigint[] = [];
    let budget = this.maxIo;
    let level: Node[] = [mount.node(request.ino)];
    for (let depth = 0; depth < Math.max(request.maxDepth, 1) && level.length > 0; depth += 1) {
      const next: Node[] = [];
      for (const dir of level) {
        if (dirs.length >= (request.maxDirs || Number.MAX_SAFE_INTEGER) || budget <= 0) {
          unvisited.push(dir.ino);
          continue;
        }
        // Whole directories only: one that does not fit is left for the client.
        const { entries, eof } = await this.list(mount, dir, 0, 0, budget);
        if (!eof) {
          unvisited.push(dir.ino);
          budget = 0;
          continue;
        }
        budget -= entries.reduce((sum, e) => sum + e.name.length + 128, 0);
        dirs.push({ entries, ino: dir.ino });
        for (const entry of entries) {
          if (
            entry.attr?.kind === FsFileType.DIRECTORY &&
            !skip.has(Buffer.from(entry.name).toString('hex'))
          ) {
            next.push(mount.node(entry.ino));
          }
        }
      }
      level = next;
    }
    return { dirs, unvisited };
  }
}

/** A child's host path, refusing names that are not one path component (spec §6.2: confinement). */
const childPath = async (mount: Mount, parent: bigint, name: Uint8Array): Promise<Buffer> => {
  const bytes = Buffer.from(name);
  if (
    bytes.length === 0 ||
    bytes.includes(0) ||
    bytes.includes(SEP[0]) ||
    (IS_WINDOWS && bytes.includes(0x5c)) ||
    bytes.equals(Buffer.from('.')) ||
    bytes.equals(Buffer.from('..'))
  ) {
    throw new FsFailure(Errno.EINVAL, 'a name must be one path component');
  }
  const dir = mount.node(parent);
  // Best effort: the parent must still be a directory, not a symlink that
  // would lead outside the root.
  const stat = await fsp.lstat(dir.path);
  if (!stat.isDirectory()) throw new FsFailure(Errno.ENOTDIR, 'the parent is not a directory');
  return Buffer.concat([dir.path, SEP, bytes]);
};

const isUnder = (path: Buffer, dir: Buffer) =>
  path.length > dir.length &&
  path.subarray(0, dir.length).equals(dir) &&
  path[dir.length] === SEP[0];

const keyOf = (stat: BigIntStats) => `${stat.dev}:${stat.ino}`;

const kindOf = (stat: BigIntStats): FsFileType => {
  if (stat.isDirectory()) return FsFileType.DIRECTORY;
  if (stat.isSymbolicLink()) return FsFileType.SYMLINK;
  // NOTICE: RBEP v1 has no type for devices, FIFOs or sockets; they are
  // reported as regular files, which the client cannot open usefully.
  return FsFileType.REGULAR;
};

const attrOf = (ino: bigint, stat: BigIntStats): FsAttr =>
  create(FsAttrSchema, {
    atimeNsec: Number(stat.atimeNs % 1_000_000_000n),
    atimeSec: stat.atimeNs / 1_000_000_000n,
    blksize: Number(stat.blksize),
    blocks: stat.blocks,
    ctimeNsec: Number(stat.ctimeNs % 1_000_000_000n),
    ctimeSec: stat.ctimeNs / 1_000_000_000n,
    gid: Number(stat.gid),
    ino,
    kind: kindOf(stat),
    mtimeNsec: Number(stat.mtimeNs % 1_000_000_000n),
    mtimeSec: stat.mtimeNs / 1_000_000_000n,
    nlink: Number(stat.nlink),
    perm: Number(stat.mode) & 0o7777,
    size: stat.size,
    uid: Number(stat.uid),
    validMs: ATTR_VALID_MS,
  });

const seconds = (ns: bigint) => Number(ns) / 1e9;
const time = (sec: bigint | undefined, nsec: number | undefined) =>
  Number(sec ?? 0n) + (nsec ?? 0) / 1e9;

// Linux open(2) flag values, which RBEP uses on the wire (spec §6.2, `FsOpen.flags`).
// Source: https://github.com/torvalds/linux/blob/v6.12/include/uapi/asm-generic/fcntl.h#L19-L36
const LINUX = { O_APPEND: 0o2000, O_EXCL: 0o200, O_RDWR: 2, O_TRUNC: 0o1000, O_WRONLY: 1 } as const;

/** Linux flags to the host's, with write-back handles opened read-write and without append (spec §6.2: writes). */
const hostOpenFlags = (linux: number, writeback: boolean): number => {
  const access = linux & 3;
  let flags = constants.O_RDONLY;
  if (access === LINUX.O_RDWR || (writeback && access === LINUX.O_WRONLY)) flags = constants.O_RDWR;
  else if (access === LINUX.O_WRONLY) flags = constants.O_WRONLY;
  if (linux & LINUX.O_TRUNC) flags |= constants.O_TRUNC;
  if (linux & LINUX.O_EXCL) flags |= constants.O_EXCL;
  if (linux & LINUX.O_APPEND && !writeback) flags |= constants.O_APPEND;
  // The last component is never followed (spec §6.2: confinement).
  if (!IS_WINDOWS) flags |= constants.O_NOFOLLOW;
  return flags;
};

// Linux renameat2(2) flags.
// Source: https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/fs.h#L50-L52
const RENAME_NOREPLACE = 1;
const RENAME_EXCHANGE = 2;

const renameWithFlags = async (from: Buffer, to: Buffer, flags: number) => {
  if (flags & RENAME_EXCHANGE) {
    throw new FsFailure(Errno.EINVAL, 'RENAME_EXCHANGE is not supported');
  }
  if (flags & RENAME_NOREPLACE) {
    // NOTICE: Node has no renameat2, so NOREPLACE is a check before the
    // rename and can race with another writer. REVIEW: spec §6.2 does not say
    // whether such a server must refuse the flag instead.
    const exists = await fsp.lstat(to).then(
      () => true,
      () => false,
    );
    if (exists) throw new FsFailure(Errno.EEXIST, 'the target exists');
  }
  await fsp.rename(from, to);
};
