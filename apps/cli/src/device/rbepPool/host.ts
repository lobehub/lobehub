import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';

import {
  type ExecStreamHandle,
  openRemoteFs,
  type RemoteFs,
  SessionClosed,
  signalToExitCode,
  StatusCode,
} from 'boxide';
import { decodeJwt } from 'jose';
import WebSocket from 'ws';

import {
  AGENT_FILES_EXTENSION,
  decodeAgentFilesResponse,
  renderAgentFiles,
} from '../execAgentFiles';
import { type OpenedRbepClientSession, openRbepClientSession } from '../execRelay';
import { credentialExtensionOf } from '../handCredentials';
import { readRemoteAgentFilesViaFs } from '../remoteContextFs';
import { copyRemoteFile, editRemoteFile, readRemoteFiles, writeRemoteFile } from '../remoteFsOps';
import { MAX_COPY_BYTES } from '../textOps';
import {
  type PoolErrorCode,
  type PoolExecClientFrame,
  type PoolExecServerFrame,
  type PoolHostStatus,
  type PoolRequest,
  type PoolRequestEnvelope,
  type PoolResponse,
  type PoolSessionSummary,
  type PoolTarget,
  RBEP_POOL_PROTOCOL_VERSION,
} from './protocol';
import {
  acquirePoolHostLock,
  createPoolEndpoint,
  readPoolHostState,
  releasePoolHostLock,
  removePoolHostState,
  writePoolHostState,
} from './state';

/** Close an idle remote RBEP session after 3 minutes with no active streams. */
export const DEFAULT_SESSION_IDLE_MS = 3 * 60_000;
/** Exit the pool host itself after 5 minutes with no sessions and no sockets. */
export const DEFAULT_HOST_IDLE_EXIT_MS = 5 * 60_000;
/** Keepalive WebSocket ping interval so NAT/edge proxies keep warm sockets open. */
export const DEFAULT_KEEPALIVE_MS = 30_000;
const PERSONAL_MAX_LIFETIME_MS = 30 * 60_000;
const WORKSPACE_MAX_LIFETIME_MS = 5 * 60_000;
const JWT_EXPIRY_SKEW_MS = 30_000;
const MAX_REQUEST_BYTES = 36 * 1024 * 1024;
const MAX_SESSIONS = 16;
const MAX_FS_MOUNTS_PER_SESSION = 32;
const MAX_CACHE_ENTRIES = 128;
const MAX_CACHE_TTL_MS = 30 * 60_000;

export type OpenPoolSessionFn = (target: PoolTarget) => Promise<OpenedRbepClientSession>;

export interface RbepPoolHostOptions {
  home: string;
  idleExitMs?: number;
  keepaliveMs?: number;
  onIdle?: () => void;
  openSession?: OpenPoolSessionFn;
  platform?: NodeJS.Platform;
  sessionIdleMs?: number;
  version: string;
}

interface PooledFsMountEntry {
  activeBorrowers: number;
  evicted: boolean;
  key: string;
  mountPromise: Promise<RemoteFs>;
}

interface PooledSessionEntry {
  activeOps: number;
  client: OpenedRbepClientSession['client'];
  closed: boolean;
  deviceId: string;
  expiresAt: number;
  fsMounts: Map<string, PooledFsMountEntry>;
  gatewayUrl: string;
  idleTimer?: NodeJS.Timeout;
  keepaliveTimer?: NodeJS.Timeout;
  key: string;
  lastUsedAt: number;
  workspaceId?: string;
  ws: WebSocket;
}

class PoolHostError extends Error {
  constructor(
    readonly code: PoolErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

const resolvePrincipalAndExpiry = (
  target: PoolTarget,
  now: number,
): { expiresAt: number; principalKey: string } => {
  const maxLifetimeMs = target.workspaceId ? WORKSPACE_MAX_LIFETIME_MS : PERSONAL_MAX_LIFETIME_MS;
  let expiresAt = now + maxLifetimeMs;
  let principalKey: string | undefined;

  try {
    const claims = decodeJwt(target.token);
    if (typeof claims.sub === 'string' && claims.sub.trim()) {
      principalKey = `jwt:${claims.sub.trim()}`;
    }
    if (typeof claims.exp === 'number' && Number.isFinite(claims.exp)) {
      const jwtDeadline = claims.exp * 1000 - JWT_EXPIRY_SKEW_MS;
      expiresAt = Math.min(expiresAt, Math.max(now + 5_000, jwtDeadline));
    }
  } catch {
    // Non-JWT token (e.g. API key or opaque service token): key by full token hash.
  }

  return {
    expiresAt,
    principalKey: principalKey ?? `raw:${sha256Hex(target.token)}`,
  };
};

export const buildPoolKey = (
  target: PoolTarget,
  now = Date.now(),
): { expiresAt: number; key: string } => {
  const { expiresAt, principalKey } = resolvePrincipalAndExpiry(target, now);
  const key = sha256Hex(
    `${target.gatewayUrl}\0${target.deviceId}\0${target.workspaceId ?? ''}\0${principalKey}`,
  );
  return { expiresAt, key };
};

const writeJsonLine = (socket: net.Socket, payload: unknown): boolean => {
  if (socket.destroyed || !socket.writable) return false;
  return socket.write(`${JSON.stringify(payload)}\n`);
};

const tokensEqual = (a: string, b: string): boolean => {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && bufA.length > 0 && timingSafeEqual(bufA, bufB);
};

const isSessionClosedError = (err: unknown): boolean => {
  if (err instanceof SessionClosed) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /session closed|websocket is not open|transport ended|eof/i.test(msg);
};

const pingEndpoint = (endpoint: string, token: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect(endpoint);
    socket.setEncoding('utf8');
    let settled = false;
    let buf = '';
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 1500);
    timer.unref();
    socket.once('connect', () => {
      socket.write(
        `${JSON.stringify({ op: 'ping', token, version: RBEP_POOL_PROTOCOL_VERSION })}\n`,
      );
    });
    socket.on('data', (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      try {
        const res = JSON.parse(buf.slice(0, nl)) as PoolResponse;
        finish(Boolean(res?.ok));
      } catch {
        finish(false);
      }
    });
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
  });

/**
 * Local persistent RBEP connection pool host (one per CLI home).
 *
 * Keeps warm `ClientSession`s (with both `exec` and `fs` capabilities) keyed by
 * `(gatewayUrl, deviceId, workspaceId, principal)` so rapid `lh device read`,
 * `edit`, `write`, `cp`, `context`, and `exec` invocations multiplex onto one
 * WebSocket instead of paying a fresh relay + RBEP handshake on every CLI call.
 */
export class RbepPoolHost {
  readonly sessions = new Map<string, PooledSessionEntry>();
  private readonly cache = new Map<string, { expiresAt: number; value: string }>();
  private readonly pendingConnects = new Map<string, Promise<PooledSessionEntry>>();
  private readonly sockets = new Set<net.Socket>();
  private server?: net.Server;
  private endpoint = '';
  private token = '';
  private stopping = false;
  private idleTimer?: NodeJS.Timeout;
  private readonly startedAt = new Date();

  constructor(private readonly options: RbepPoolHostOptions) {}

  private get platform() {
    return this.options.platform ?? process.platform;
  }

  private get sessionIdleMs() {
    return this.options.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS;
  }

  private get idleExitMs() {
    return this.options.idleExitMs ?? DEFAULT_HOST_IDLE_EXIT_MS;
  }

  private get keepaliveMs() {
    return this.options.keepaliveMs ?? DEFAULT_KEEPALIVE_MS;
  }

  private get openSession(): OpenPoolSessionFn {
    return (
      this.options.openSession ??
      ((target) =>
        openRbepClientSession({
          deviceId: target.deviceId,
          gatewayUrl: target.gatewayUrl,
          token: target.token,
          workspaceId: target.workspaceId,
        }))
    );
  }

  async start(): Promise<boolean> {
    const { home } = this.options;
    fs.mkdirSync(home, { mode: 0o700, recursive: true });
    const reachable = async () => {
      const existing = readPoolHostState(home);
      if (!existing) return false;
      return pingEndpoint(existing.endpoint, existing.token);
    };
    if (!(await acquirePoolHostLock(home, reachable))) return false;

    try {
      const previous = readPoolHostState(home);
      const endpoint = createPoolEndpoint(home, this.platform);
      const server = net.createServer((socket) => this.handleConnection(socket));
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(endpoint, () => {
          server.off('error', reject);
          resolve();
        });
      });
      if (this.platform !== 'win32') {
        try {
          fs.chmodSync(endpoint, 0o600);
        } catch {
          // Best effort.
        }
      }
      this.server = server;
      this.endpoint = endpoint;
      this.token = randomBytes(24).toString('hex');
      writePoolHostState(home, {
        capabilities: ['prewarm', 'rendered-agent-files', 'fast-fs-v1'],
        endpoint: this.endpoint,
        pid: process.pid,
        token: this.token,
        version: this.options.version,
      });
      if (
        previous &&
        previous.endpoint !== endpoint &&
        this.platform !== 'win32' &&
        !previous.endpoint.startsWith('\\\\.\\pipe\\')
      ) {
        fs.rmSync(previous.endpoint, { force: true });
      }
      this.scheduleHostIdleCheck();
      return true;
    } catch (error) {
      releasePoolHostLock(this.options.home);
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    for (const entry of Array.from(this.sessions.values())) {
      this.evictEntry(entry, 'pool shutdown');
    }
    this.cache.clear();
    for (const socket of Array.from(this.sockets)) {
      socket.destroy();
    }
    this.sockets.clear();

    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (this.endpoint && this.platform !== 'win32') {
      fs.rmSync(this.endpoint, { force: true });
    }
    removePoolHostState(this.options.home, this.token);
    releasePoolHostLock(this.options.home);
  }

  private scheduleHostIdleCheck() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    if (this.stopping) return;
    if (this.sessions.size > 0 || this.pendingConnects.size > 0 || this.sockets.size > 0) return;

    this.idleTimer = setTimeout(() => {
      if (this.sessions.size > 0 || this.pendingConnects.size > 0 || this.sockets.size > 0) return;
      void this.stop().finally(() => this.options.onIdle?.());
    }, this.idleExitMs);
    this.idleTimer.unref();
  }

  private isEntryUsable(entry: PooledSessionEntry): boolean {
    return !entry.closed && entry.ws.readyState === WebSocket.OPEN && Date.now() < entry.expiresAt;
  }

  private touchEntryIdleTimer(entry: PooledSessionEntry) {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    if (entry.closed || entry.activeOps > 0) return;
    entry.idleTimer = setTimeout(() => {
      if (entry.activeOps === 0) {
        this.evictEntry(entry, 'idle timeout');
      }
    }, this.sessionIdleMs);
    entry.idleTimer.unref();
  }

  private evictEntry(entry: PooledSessionEntry, reason: string) {
    if (entry.closed) return;
    entry.closed = true;
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
    if (entry.keepaliveTimer) {
      clearTimeout(entry.keepaliveTimer);
      entry.keepaliveTimer = undefined;
    }
    if (this.sessions.get(entry.key) === entry) {
      this.sessions.delete(entry.key);
    }
    for (const mount of entry.fsMounts.values()) {
      mount.evicted = true;
      void mount.mountPromise
        .then((fsHandle) => {
          try {
            fsHandle.close();
          } catch {
            // Ignore already-closed mount.
          }
        })
        .catch(() => {});
    }
    entry.fsMounts.clear();
    try {
      entry.client.close(StatusCode.OK, reason);
    } catch {
      // Ignore already-closed client.
    }
    try {
      if (entry.ws.readyState === WebSocket.OPEN || entry.ws.readyState === WebSocket.CONNECTING) {
        entry.ws.close(1000);
      }
    } catch {
      // Ignore already-closed socket.
    }
    this.scheduleHostIdleCheck();
  }

  private evictOldestIdleIfFull() {
    if (this.sessions.size < MAX_SESSIONS) return;
    let oldest: PooledSessionEntry | undefined;
    for (const entry of this.sessions.values()) {
      if (entry.activeOps > 0) continue;
      if (!oldest || entry.lastUsedAt < oldest.lastUsedAt) oldest = entry;
    }
    if (oldest) this.evictEntry(oldest, 'pool capacity');
  }

  private async acquireSession(
    target: PoolTarget,
    forceFresh = false,
  ): Promise<{ entry: PooledSessionEntry; reused: boolean }> {
    const now = Date.now();
    const { expiresAt, key } = buildPoolKey(target, now);

    const existing = this.sessions.get(key);
    if (existing) {
      if (!forceFresh && this.isEntryUsable(existing)) {
        existing.lastUsedAt = now;
        // Extend expiry if the caller supplied a fresher token (up to the new token's bound).
        if (expiresAt > existing.expiresAt) existing.expiresAt = expiresAt;
        return { entry: existing, reused: true };
      }
      this.evictEntry(existing, forceFresh ? 'refresh' : 'stale');
    }

    const inflight = this.pendingConnects.get(key);
    if (inflight && !forceFresh) {
      const entry = await inflight;
      if (this.isEntryUsable(entry)) {
        entry.lastUsedAt = Date.now();
        return { entry, reused: true };
      }
    }

    const connectPromise = (async () => {
      this.evictOldestIdleIfFull();
      const { client, ws } = await this.openSession(target);
      const entry: PooledSessionEntry = {
        activeOps: 0,
        client,
        closed: false,
        deviceId: target.deviceId,
        expiresAt,
        fsMounts: new Map(),
        gatewayUrl: target.gatewayUrl,
        key,
        lastUsedAt: Date.now(),
        workspaceId: target.workspaceId,
        ws,
      };

      const onUpstreamGone = () => this.evictEntry(entry, 'upstream closed');
      ws.once('close', onUpstreamGone);
      ws.once('error', onUpstreamGone);

      if (this.keepaliveMs > 0 && typeof ws.ping === 'function') {
        entry.keepaliveTimer = setInterval(() => {
          if (entry.closed) return;
          if (ws.readyState !== WebSocket.OPEN) {
            this.evictEntry(entry, 'socket closed');
            return;
          }
          try {
            ws.ping();
          } catch {
            this.evictEntry(entry, 'ping failed');
          }
        }, this.keepaliveMs);
        entry.keepaliveTimer.unref();
      }

      if (this.stopping) {
        this.evictEntry(entry, 'pool stopping');
        throw new PoolHostError('stopping', 'RBEP pool host is shutting down.');
      }

      this.sessions.set(key, entry);
      this.touchEntryIdleTimer(entry);
      return entry;
    })();

    this.pendingConnects.set(key, connectPromise);
    try {
      const entry = await connectPromise;
      return { entry, reused: false };
    } catch (error) {
      if (error instanceof PoolHostError) throw error;
      throw new PoolHostError(
        'connect_failed',
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      if (this.pendingConnects.get(key) === connectPromise) {
        this.pendingConnects.delete(key);
      }
      this.scheduleHostIdleCheck();
    }
  }

  /**
   * Reuses mounted `RemoteFs` streams across `fs_read|fs_edit|fs_write|fs_cp`
   * calls on the same pooled RBEP session, saving a full `FsOpen` round-trip
   * (~200ms over WAN) on every warm file operation.
   *
   * Tracks active borrowers so evicting an entry under high concurrency never
   * closes a mount while another operation is still reading/writing through it.
   */
  private createPooledOpenFs(entry: PooledSessionEntry) {
    const closeMountNow = (mount: PooledFsMountEntry) => {
      void mount.mountPromise
        .then((oldFs) => {
          try {
            oldFs.close();
          } catch {
            // ignore
          }
        })
        .catch(() => {});
    };

    const evictMount = (mount: PooledFsMountEntry) => {
      if (entry.fsMounts.get(mount.key) === mount) {
        entry.fsMounts.delete(mount.key);
      }
      mount.evicted = true;
      if (mount.activeBorrowers === 0) {
        closeMountNow(mount);
      }
    };

    return async (
      client: OpenedRbepClientSession['client'],
      root: string,
      options?: { readOnly?: boolean },
    ): Promise<RemoteFs> => {
      const readOnly = Boolean(options?.readOnly);
      const rwKey = `rw\0${root}`;
      const roKey = `ro\0${root}`;
      const serverCaps = client.welcome?.capabilities;
      const canOpenWritable = !serverCaps || serverCaps.includes('fs.write');

      let mount = entry.fsMounts.get(rwKey) ?? (readOnly ? entry.fsMounts.get(roKey) : undefined);
      if (mount) {
        // Promote hit to MRU tail for true LRU eviction.
        entry.fsMounts.delete(mount.key);
        entry.fsMounts.set(mount.key, mount);
      } else {
        if (entry.fsMounts.size >= MAX_FS_MOUNTS_PER_SESSION) {
          // Prefer evicting the least-recently-used idle mount; only defer-close
          // an active one if every cached slot is concurrently borrowed.
          let victim: PooledFsMountEntry | undefined;
          for (const candidate of entry.fsMounts.values()) {
            if (candidate.activeBorrowers === 0) {
              victim = candidate;
              break;
            }
          }
          victim ??= entry.fsMounts.values().next().value;
          if (victim) evictMount(victim);
        }

        // Consolidate read/write mounts into a single writable mount whenever the
        // server supports `fs.write`, eliminating a second `FsMount` RTT when
        // `edit` or `write` follows `read` in the same directory.
        const preferWritable = !readOnly || canOpenWritable;
        const initialKey = preferWritable ? rwKey : roKey;
        const created: PooledFsMountEntry = {
          activeBorrowers: 0,
          evicted: false,
          key: initialKey,
          mountPromise: Promise.resolve(undefined as unknown as RemoteFs),
        };
        created.mountPromise = (async () => {
          try {
            return await openRemoteFs(client, root, { readOnly: !preferWritable });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const isReadOnlyRefusal =
              readOnly &&
              preferWritable &&
              /read-only|EROFS|PERMISSION|EACCES|UNSUPPORTED/i.test(msg);
            if (isReadOnlyRefusal) {
              if (entry.fsMounts.get(initialKey) === created) {
                entry.fsMounts.delete(initialKey);
                created.key = roKey;
                entry.fsMounts.set(roKey, created);
              }
              return await openRemoteFs(client, root, { readOnly: true });
            }
            throw err;
          }
        })().catch((err) => {
          if (entry.fsMounts.get(created.key) === created) {
            entry.fsMounts.delete(created.key);
          }
          created.evicted = true;
          throw err;
        });
        entry.fsMounts.set(initialKey, created);
        mount = created;
      }

      // Reserve the borrower before awaiting so another concurrent acquisition
      // sees this mount as in-use and won't close it out from under us.
      mount.activeBorrowers += 1;
      let handle: RemoteFs;
      try {
        handle = await mount.mountPromise;
      } catch (err) {
        mount.activeBorrowers = Math.max(0, mount.activeBorrowers - 1);
        throw err;
      }

      let released = false;
      const releaseBorrower = () => {
        if (released) return;
        released = true;
        mount.activeBorrowers = Math.max(0, mount.activeBorrowers - 1);
        if (mount.evicted && mount.activeBorrowers === 0) {
          closeMountNow(mount);
        }
      };

      // Borrowed proxy: caller's `finally { fs.close() }` releases this borrow
      // and closes the underlying mount only if it was already evicted.
      return new Proxy(handle, {
        get(target, prop, receiver) {
          if (prop === 'close') return releaseBorrower;
          const value = Reflect.get(target, prop, receiver);
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            try {
              const res = (value as (...a: unknown[]) => unknown).apply(target, args);
              if (res && typeof (res as Promise<unknown>).catch === 'function') {
                return (res as Promise<unknown>).catch((err) => {
                  if (isSessionClosedError(err)) evictMount(mount);
                  throw err;
                });
              }
              return res;
            } catch (err) {
              if (isSessionClosedError(err)) evictMount(mount);
              throw err;
            }
          };
        },
      });
    };
  }

  private async runWithPooledSession<T>(
    target: PoolTarget,
    fn: (entry: PooledSessionEntry) => Promise<T>,
  ): Promise<T> {
    let { entry, reused } = await this.acquireSession(target, false);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      entry.activeOps += 1;
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = undefined;
      }
      try {
        const result = await fn(entry);
        entry.lastUsedAt = Date.now();
        return result;
      } catch (error) {
        if (attempt === 0 && reused && isSessionClosedError(error)) {
          this.evictEntry(entry, 'stale session retry');
          ({ entry, reused } = await this.acquireSession(target, true));
          continue;
        }
        if (isSessionClosedError(error)) {
          this.evictEntry(entry, 'session error');
        }
        throw error;
      } finally {
        entry.activeOps = Math.max(0, entry.activeOps - 1);
        this.touchEntryIdleTimer(entry);
      }
    }
    throw new PoolHostError('connect_failed', 'Exhausted pooled RBEP session retries.');
  }

  private handleConnection(socket: net.Socket) {
    if (this.stopping) {
      writeJsonLine(socket, {
        code: 'stopping',
        error: 'RBEP pool host is shutting down.',
        ok: false,
      } satisfies PoolResponse);
      socket.end();
      return;
    }

    this.sockets.add(socket);
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }

    socket.setEncoding('utf8');
    let buffer = '';
    let handledHeader = false;

    socket.once('close', () => {
      this.sockets.delete(socket);
      this.scheduleHostIdleCheck();
    });
    socket.once('error', () => {
      this.sockets.delete(socket);
      this.scheduleHostIdleCheck();
    });

    const onData = (chunk: string) => {
      if (handledHeader) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_REQUEST_BYTES) {
        handledHeader = true;
        socket.off('data', onData);
        writeJsonLine(socket, {
          code: 'bad_request',
          error: 'Request exceeded maximum size.',
          ok: false,
        } satisfies PoolResponse);
        socket.end();
        return;
      }

      const nl = buffer.indexOf('\n');
      if (nl === -1) return;
      handledHeader = true;
      socket.off('data', onData);

      const line = buffer.slice(0, nl);
      const rest = buffer.slice(nl + 1);
      void this.dispatchLine(socket, line, rest);
    };

    socket.on('data', onData);
  }

  private async dispatchLine(socket: net.Socket, line: string, rest: string) {
    let envelope: PoolRequestEnvelope;
    try {
      envelope = JSON.parse(line) as PoolRequestEnvelope;
    } catch {
      writeJsonLine(socket, {
        code: 'bad_request',
        error: 'Malformed JSON request.',
        ok: false,
      } satisfies PoolResponse);
      socket.end();
      return;
    }

    if (envelope.version !== RBEP_POOL_PROTOCOL_VERSION) {
      writeJsonLine(socket, {
        code: 'unsupported_version',
        error: `Unsupported pool protocol version: ${String(envelope.version)}`,
        ok: false,
      } satisfies PoolResponse);
      socket.end();
      return;
    }

    if (typeof envelope.token !== 'string' || !tokensEqual(envelope.token, this.token)) {
      writeJsonLine(socket, {
        code: 'unauthorized',
        error: 'Invalid pool auth token.',
        ok: false,
      } satisfies PoolResponse);
      socket.end();
      return;
    }

    try {
      if (envelope.op === 'exec') {
        await this.handleExec(socket, envelope, rest);
        return;
      }

      const result = await this.handleUnary(envelope);
      writeJsonLine(socket, { ok: true, result } satisfies PoolResponse);
      socket.end();

      if (envelope.op === 'shutdown') {
        void this.stop().finally(() => this.options.onIdle?.());
      }
    } catch (error) {
      const code: PoolErrorCode =
        error instanceof PoolHostError
          ? error.code
          : envelope.op.startsWith('fs_')
            ? 'fs_failed'
            : 'exec_failed';
      writeJsonLine(socket, {
        code,
        error: error instanceof Error ? error.message : String(error),
        ok: false,
      } satisfies PoolResponse);
      socket.end();
    }
  }

  private async handleUnary(req: Exclude<PoolRequest, { op: 'exec' }>): Promise<unknown> {
    switch (req.op) {
      case 'ping': {
        return { ok: true, pid: process.pid, version: this.options.version };
      }
      case 'shutdown': {
        return { stopping: true };
      }
      case 'prewarm': {
        const { reused } = await this.acquireSession(req.target, false);
        return { reused, warmed: true };
      }
      case 'cache_get': {
        const now = Date.now();
        const hits: Record<string, string> = {};
        for (const key of req.keys) {
          const entry = this.cache.get(key);
          if (!entry) continue;
          if (entry.expiresAt <= now) {
            this.cache.delete(key);
            continue;
          }
          hits[key] = entry.value;
        }
        return hits;
      }
      case 'cache_set': {
        const now = Date.now();
        let stored = 0;
        for (const item of req.entries) {
          if (!item.key || typeof item.value !== 'string') continue;
          const ttlMs = Math.min(Math.max(0, Math.floor(item.ttlMs)), MAX_CACHE_TTL_MS);
          if (ttlMs <= 0) continue;
          if (this.cache.size >= MAX_CACHE_ENTRIES && !this.cache.has(item.key)) {
            const oldestKey = this.cache.keys().next().value;
            if (oldestKey !== undefined) this.cache.delete(oldestKey);
          }
          this.cache.set(item.key, { expiresAt: now + ttlMs, value: item.value });
          stored += 1;
        }
        return { stored };
      }
      case 'cache_delete': {
        let deleted = 0;
        for (const key of req.keys) {
          if (this.cache.delete(key)) deleted += 1;
        }
        return { deleted };
      }
      case 'status': {
        const now = Date.now();
        const sessions: PoolSessionSummary[] = [...this.sessions.values()].map((s) => ({
          activeOps: s.activeOps,
          deviceId: s.deviceId,
          expiresAt: new Date(s.expiresAt).toISOString(),
          gatewayUrl: s.gatewayUrl,
          idleMs: Math.max(0, now - s.lastUsedAt),
          ...(s.workspaceId ? { workspaceId: s.workspaceId } : {}),
        }));
        const status: PoolHostStatus = {
          endpoint: this.endpoint,
          pid: process.pid,
          sessions,
          startedAt: this.startedAt.toISOString(),
          version: this.options.version,
        };
        return status;
      }
      case 'fs_read': {
        return this.runWithPooledSession(req.target, (entry) =>
          readRemoteFiles(entry.client, req.paths, {
            cwd: req.cwd,
            deviceId: req.target.deviceId,
            imageDir: req.imageDir,
            limit: req.limit,
            offset: req.offset,
            openFs: this.createPooledOpenFs(entry),
            raw: req.raw,
          }),
        );
      }
      case 'fs_edit': {
        return this.runWithPooledSession(req.target, (entry) =>
          editRemoteFile(entry.client, req.path, {
            cwd: req.cwd,
            dryRun: req.dryRun,
            newString: req.newString,
            oldString: req.oldString,
            openFs: this.createPooledOpenFs(entry),
            replaceAll: req.replaceAll,
          }),
        );
      }
      case 'fs_write': {
        let bytes: Buffer;
        if (req.contentFilePath) {
          bytes = await fs.promises.readFile(req.contentFilePath);
          if (bytes.byteLength > MAX_COPY_BYTES) {
            throw new PoolHostError(
              'bad_request',
              `Local file "${req.contentFilePath}" is ${bytes.byteLength} bytes, exceeding the ${MAX_COPY_BYTES}-byte limit.`,
            );
          }
        } else if (typeof req.contentBase64 === 'string') {
          bytes = Buffer.from(req.contentBase64, 'base64');
        } else {
          throw new PoolHostError(
            'bad_request',
            'fs_write requires either contentBase64 or contentFilePath.',
          );
        }
        return this.runWithPooledSession(req.target, (entry) =>
          writeRemoteFile(entry.client, req.path, {
            append: req.append,
            content: bytes,
            cwd: req.cwd,
            mkdir: req.mkdir,
            openFs: this.createPooledOpenFs(entry),
          }),
        );
      }
      case 'fs_cp': {
        return this.runWithPooledSession(req.target, (entry) =>
          copyRemoteFile(entry.client, req.src, req.dst, {
            cwd: req.cwd,
            openFs: this.createPooledOpenFs(entry),
          }),
        );
      }
      case 'fs_context': {
        return this.runWithPooledSession(req.target, (entry) =>
          readRemoteAgentFilesViaFs(entry.client, req.path ?? '', {
            openFs: this.createPooledOpenFs(entry),
          }),
        );
      }
      default: {
        throw new PoolHostError('bad_request', `Unknown pool op: ${String((req as any).op)}`);
      }
    }
  }

  private async handleExec(
    socket: net.Socket,
    req: Extract<PoolRequest, { op: 'exec' }>,
    initialRest: string,
  ): Promise<void> {
    const acquired = await this.acquireSession(req.target, false);
    let { entry } = acquired;
    const { reused } = acquired;
    let handle: ExecStreamHandle | undefined;
    let exitCode = 1;
    let accepted = false;

    const runExecOnEntry = (
      targetEntry: PooledSessionEntry,
      allowRetry: boolean,
    ): Promise<void> => {
      targetEntry.activeOps += 1;
      if (targetEntry.idleTimer) {
        clearTimeout(targetEntry.idleTimer);
        targetEntry.idleTimer = undefined;
      }

      return new Promise<void>((resolve, reject) => {
        let settled = false;
        let clientBuffer = initialRest;
        let sendWhenAccepted: PoolExecServerFrame | undefined;

        const finish = (err?: unknown) => {
          if (settled) return;
          settled = true;
          socket.off('data', onClientData);
          socket.off('close', onClientGone);
          socket.off('error', onClientGone);
          targetEntry.activeOps = Math.max(0, targetEntry.activeOps - 1);
          targetEntry.lastUsedAt = Date.now();
          this.touchEntryIdleTimer(targetEntry);
          if (err) reject(err);
          else resolve();
        };

        const sendFrame = (frame: PoolExecServerFrame) => {
          writeJsonLine(socket, frame);
        };

        const ensureAccepted = () => {
          if (accepted) return;
          accepted = true;
          writeJsonLine(socket, { ok: true, result: { connected: true } } satisfies PoolResponse);
          if (sendWhenAccepted) sendFrame(sendWhenAccepted);
        };

        const processClientFrame = (rawLine: string) => {
          if (!rawLine || !handle) return;
          try {
            const frame = JSON.parse(rawLine) as PoolExecClientFrame;
            switch (frame.kind) {
              case 'stdin': {
                void handle.sendStdin(Buffer.from(frame.data, 'base64')).catch(() => {});
                break;
              }
              case 'stdin_eof': {
                void handle.sendStdinEof().catch(() => {});
                break;
              }
              case 'resize': {
                void handle.resize(frame.rows, frame.cols).catch(() => {});
                break;
              }
              case 'signal': {
                void handle.signal(frame.signal).catch(() => {});
                break;
              }
            }
          } catch {
            // Ignore malformed client stream frames.
          }
        };

        const drainClientBuffer = () => {
          let nl = clientBuffer.indexOf('\n');
          while (nl !== -1) {
            const frameLine = clientBuffer.slice(0, nl);
            clientBuffer = clientBuffer.slice(nl + 1);
            processClientFrame(frameLine);
            nl = clientBuffer.indexOf('\n');
          }
        };

        const onClientData = (chunk: string) => {
          clientBuffer += chunk;
          drainClientBuffer();
        };

        const onClientGone = () => {
          if (handle && !settled) {
            void handle.signal('TERM').catch(() => {});
          }
          finish();
        };

        const credentials = credentialExtensionOf(targetEntry.client, req.credentialTicket);
        if (credentials.notice)
          sendWhenAccepted = {
            data: Buffer.from(credentials.notice).toString('base64'),
            kind: 'stderr',
          };

        try {
          handle = targetEntry.client.openExec(
            {
              argv: req.argv,
              clearEnv: false,
              cwd: req.cwd ?? '',
              env: req.env ?? {},
              ...(credentials.extensions ? { extensions: credentials.extensions } : {}),
              noStdin: false,
              tty: req.tty ? { cols: req.tty.cols, rows: req.tty.rows } : undefined,
            },
            {
              onClose: (reason) => {
                if (
                  allowRetry &&
                  !accepted &&
                  reason.code !== StatusCode.OK &&
                  isSessionClosedError(new Error(reason.message || 'session closed'))
                ) {
                  finish(new SessionClosed(reason.message || 'session closed'));
                  return;
                }
                ensureAccepted();
                const closeMessage =
                  reason.code !== StatusCode.OK && reason.message ? reason.message : undefined;
                const emitExit = () => {
                  sendFrame({
                    ...(closeMessage ? { closeMessage } : {}),
                    code: exitCode,
                    kind: 'exited',
                  });
                  socket.end();
                  finish();
                };

                if (req.wantAgentFiles && handle) {
                  void handle.extensions
                    .then((extensions) => {
                      const raw = extensions[AGENT_FILES_EXTENSION];
                      if (raw) {
                        let rendered: string | undefined;
                        if (req.agentFilesSessionKey) {
                          const decoded = decodeAgentFilesResponse(raw);
                          if (decoded) {
                            rendered = renderAgentFiles(decoded, {
                              deviceId: req.target.deviceId,
                              sessionKey: req.agentFilesSessionKey,
                            });
                          }
                        }
                        sendFrame({
                          data: Buffer.from(raw).toString('base64'),
                          kind: 'agent_files',
                          ...(rendered ? { rendered } : {}),
                        });
                      }
                    })
                    .catch(() => {})
                    .finally(emitExit);
                } else {
                  emitExit();
                }
              },
              onOutput: (out) => {
                ensureAccepted();
                switch (out.body.case) {
                  case 'stdout': {
                    sendFrame({
                      data: Buffer.from(out.body.value).toString('base64'),
                      kind: 'stdout',
                    });
                    break;
                  }
                  case 'stderr': {
                    sendFrame({
                      data: Buffer.from(out.body.value).toString('base64'),
                      kind: 'stderr',
                    });
                    break;
                  }
                  case 'exited': {
                    if (out.body.value.status.case === 'code') {
                      exitCode = out.body.value.status.value;
                    } else if (out.body.value.status.case === 'signal') {
                      exitCode = signalToExitCode(out.body.value.status.value);
                    }
                    break;
                  }
                  default: {
                    break;
                  }
                }
              },
            },
          );
        } catch (err) {
          finish(err);
          return;
        }

        // Wait until the stream is opened synchronously; send accepted immediately
        // if we know the session wasn't reused or once the stream starts flowing.
        if (!allowRetry) ensureAccepted();
        socket.on('data', onClientData);
        socket.once('close', onClientGone);
        socket.once('error', onClientGone);
        drainClientBuffer();
      });
    };

    try {
      await runExecOnEntry(entry, reused);
    } catch (error) {
      if (reused && !accepted && isSessionClosedError(error)) {
        this.evictEntry(entry, 'stale exec retry');
        ({ entry } = await this.acquireSession(req.target, true));
        await runExecOnEntry(entry, false);
        return;
      }
      if (isSessionClosedError(error)) {
        this.evictEntry(entry, 'exec session error');
      }
      throw error;
    }
  }
}
