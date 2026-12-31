import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  stripInheritedRunIdentity,
} from '@lobechat/heterogeneous-agents/protocol';

import { cliVersion } from '../../pkg';
import {
  decodeAgentFilesResponse,
  renderAgentFiles,
  resolveAgentFilesSessionKey,
  shouldRequestAgentFiles,
} from '../execAgentFiles';
import {
  type RemoteDeviceContextOptions,
  type RemoteDeviceExecOptions,
  runRemoteDeviceContext,
  runRemoteDeviceExec,
  withRemoteFsSession,
} from '../execRelay';
import {
  REMOTE_EXEC_TIMEOUT_EXIT_CODE,
  resolveEffectiveRemoteExecTimeoutMs,
  startRemoteExecTimeout,
} from '../execTimeout';
import type { RemoteAgentFilesViaFsResult } from '../remoteContextFs';
import {
  copyRemoteFile,
  editRemoteFile,
  readRemoteFiles,
  type RemoteCopyResult,
  type RemoteEditResult,
  type RemoteReadItemResult,
  type RemoteWriteResult,
  writeRemoteFile,
} from '../remoteFsOps';
import {
  getPoolHomeDir,
  getPoolLogPath,
  type PoolCacheEntry,
  type PoolErrorCode,
  type PoolExecClientFrame,
  type PoolExecServerFrame,
  type PoolHostStatus,
  type PoolRequest,
  type PoolResponse,
  type PoolTarget,
  RBEP_POOL_PROTOCOL_VERSION,
} from './protocol';
import { readPoolHostState } from './state';

const HOST_START_TIMEOUT_MS = 5_000;

/**
 * Env vars the detached pool host must NOT inherit so it stays decoupled from
 * any individual agent run's conversation identity or short-lived token.
 */
const POOL_HOST_ENV_DENYLIST = [
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  'LOBEHUB_JWT',
  'LOBEHUB_OPERATION_ID',
  'LOBEHUB_TOPIC_ID',
];

export class RbepPoolClientError extends Error {
  constructor(
    readonly code: PoolErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface RbepPoolClientOptions {
  /** Override expected pool host version (defaults to `cliVersion`; pass `false` to skip version restart). */
  expectedVersion?: string | false;
  home?: string;
}

const resolveHome = (options: RbepPoolClientOptions = {}) => options.home ?? getPoolHomeDir();

/**
 * Pooling is enabled by default for `lh device` commands and can be opted out
 * with `LOBEHUB_DEVICE_POOL=0` or `LOBEHUB_DEVICE_POOL=false`.
 */
export const isRbepPoolEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => {
  const raw = env.LOBEHUB_DEVICE_POOL?.trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off';
};

const isUnavailable = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'EPIPE';
};

const buildPoolHostEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const next = stripInheritedRunIdentity(env);
  for (const key of POOL_HOST_ENV_DENYLIST) delete next[key];
  next.ELECTRON_RUN_AS_NODE = '1';
  return next;
};

export const openPoolRequest = (
  request: PoolRequest,
  options: RbepPoolClientOptions = {},
): Promise<{ response: PoolResponse; rest: string; socket: net.Socket }> => {
  const state = readPoolHostState(resolveHome(options));
  if (!state) {
    return Promise.reject(
      new RbepPoolClientError('host_unavailable', 'No RBEP pool host is running on this machine.'),
    );
  }

  return new Promise((resolve, reject) => {
    const socket = net.connect(state.endpoint);
    socket.setEncoding('utf8');
    let buffer = '';
    let settled = false;

    const onData = (chunk: string) => {
      buffer += chunk;
      const nl = buffer.indexOf('\n');
      if (nl === -1) return;
      settled = true;
      socket.off('data', onData);
      try {
        resolve({
          response: JSON.parse(buffer.slice(0, nl)) as PoolResponse,
          rest: buffer.slice(nl + 1),
          socket,
        });
      } catch {
        socket.destroy();
        reject(
          new RbepPoolClientError('bad_request', 'The RBEP pool host sent a malformed response.'),
        );
      }
    };

    socket.on('data', onData);
    socket.once('connect', () => {
      socket.write(
        `${JSON.stringify({ ...request, token: state.token, version: RBEP_POOL_PROTOCOL_VERSION })}\n`,
      );
    });
    socket.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(
        isUnavailable(error)
          ? new RbepPoolClientError('host_unavailable', 'RBEP pool host is not reachable.')
          : error,
      );
    });
    socket.once('close', () => {
      if (settled) return;
      settled = true;
      reject(
        new RbepPoolClientError('host_unavailable', 'The RBEP pool host closed the connection.'),
      );
    });
  });
};

export const requestPool = async <T>(
  req: PoolRequest,
  options: RbepPoolClientOptions = {},
): Promise<T> => {
  const { response, socket } = await openPoolRequest(req, options);
  socket.destroy();
  if (!response.ok) throw new RbepPoolClientError(response.code, response.error);
  return response.result as T;
};

const pingPool = async (options: RbepPoolClientOptions): Promise<boolean> => {
  try {
    await requestPool({ op: 'ping' }, options);
    return true;
  } catch (error) {
    if (
      error instanceof RbepPoolClientError &&
      (error.code === 'host_unavailable' ||
        error.code === 'stopping' ||
        error.code === 'unsupported_version')
    ) {
      return false;
    }
    throw error;
  }
};

/**
 * Ensures the detached `lh device _pool` host is running, spawning it on demand
 * and transparently rolling over hosts started by an older CLI version.
 */
export const ensurePoolHost = async (options: RbepPoolClientOptions = {}): Promise<void> => {
  const home = resolveHome(options);
  const expectedVersion =
    options.expectedVersion === false ? undefined : (options.expectedVersion ?? cliVersion);
  const existingState = readPoolHostState(home);
  if (
    existingState &&
    expectedVersion &&
    existingState.version !== expectedVersion &&
    (options.expectedVersion !== undefined || existingState.pid !== process.pid)
  ) {
    await stopPoolHost(options).catch(() => {});
    const stopDeadline = Date.now() + 1000;
    while (Date.now() < stopDeadline) {
      const current = readPoolHostState(home);
      if (!current || current.token !== existingState.token) break;
      await delay(25);
    }
  } else if (await pingPool(options)) {
    return;
  }

  fs.mkdirSync(home, { mode: 0o700, recursive: true });
  const logFd = fs.openSync(getPoolLogPath(home), 'a');
  const entry = process.argv[1] ? [path.resolve(process.argv[1])] : [];
  const child = spawn(process.execPath, [...process.execArgv, ...entry, 'device', '_pool'], {
    detached: true,
    env: buildPoolHostEnv(process.env),
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(logFd);

  let exited: number | null = null;
  child.once('exit', (code) => {
    exited = code ?? 1;
  });

  const deadline = Date.now() + HOST_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await delay(50);
    if (await pingPool(options)) return;
    // Exit 0 means a racing host won the lock; keep pinging it.
    if (exited !== null && exited !== 0) break;
  }
  throw new RbepPoolClientError(
    'host_unavailable',
    `The RBEP pool host did not start. See ${getPoolLogPath(home)} for details.`,
  );
};

const requestWithPoolHost = async <T>(
  req: PoolRequest,
  options: RbepPoolClientOptions = {},
): Promise<T> => {
  await ensurePoolHost(options);
  try {
    return await requestPool<T>(req, options);
  } catch (error) {
    const retryable =
      error instanceof RbepPoolClientError &&
      (error.code === 'host_unavailable' ||
        error.code === 'stopping' ||
        error.code === 'unsupported_version');
    if (!retryable) throw error;
    await ensurePoolHost(options);
    return requestPool<T>(req, options);
  }
};

export const getPoolStatus = (
  options: RbepPoolClientOptions = {},
): Promise<PoolHostStatus | null> =>
  requestPool<PoolHostStatus>({ op: 'status' }, options).catch((error) => {
    if (error instanceof RbepPoolClientError && error.code === 'host_unavailable') return null;
    throw error;
  });

export const stopPoolHost = async (options: RbepPoolClientOptions = {}): Promise<boolean> => {
  try {
    await requestPool({ op: 'shutdown' }, options);
    return true;
  } catch (error) {
    if (error instanceof RbepPoolClientError && error.code === 'host_unavailable') return false;
    throw error;
  }
};

/**
 * Reads short-lived in-memory cache entries from an already-running RBEP pool
 * host without spawning one. Returns `{}` when pooling is disabled or idle.
 */
export const getPoolCache = async (
  keys: string[],
  options: RbepPoolClientOptions = {},
): Promise<Record<string, string>> => {
  if (!isRbepPoolEnabled() || keys.length === 0) return {};
  try {
    return await requestPool<Record<string, string>>({ keys, op: 'cache_get' }, options);
  } catch {
    return {};
  }
};

/**
 * Stores short-lived entries (e.g. discovered gateway URL or workspace exec
 * token) in the RBEP pool host's process memory so subsequent `lh device`
 * invocations skip redundant HTTP discovery and token-minting round trips.
 * Best-effort: never fails the caller if the pool host is unavailable.
 */
export const setPoolCache = async (
  entries: PoolCacheEntry[],
  options: RbepPoolClientOptions = {},
): Promise<void> => {
  if (!isRbepPoolEnabled() || entries.length === 0) return;
  try {
    await requestPool({ entries, op: 'cache_set' }, options);
  } catch {
    // Pool host may not be started yet on a cold call; ignore safely.
  }
};

export const deletePoolCache = async (
  keys: string[],
  options: RbepPoolClientOptions = {},
): Promise<void> => {
  if (!isRbepPoolEnabled() || keys.length === 0) return;
  try {
    await requestPool({ keys, op: 'cache_delete' }, options);
  } catch {
    // Ignore when pool host is not running.
  }
};

/**
 * Ensures the RBEP pool host is running and opens (or refreshes) a warm RBEP
 * session to `ctx.deviceId` in advance so the first remote tool call skips
 * WebSocket + RBEP handshake latency. Best-effort: never throws.
 */
export const prewarmPoolSession = async (ctx: PooledFsTarget): Promise<boolean> => {
  if (!isRbepPoolEnabled()) return false;
  try {
    await requestWithPoolHost({ op: 'prewarm', target: toPoolTarget(ctx) }, ctx.poolOptions);
    return true;
  } catch {
    return false;
  }
};

const isPoolUnavailableError = (error: unknown): boolean =>
  error instanceof RbepPoolClientError &&
  (error.code === 'host_unavailable' ||
    error.code === 'stopping' ||
    error.code === 'unsupported_version');

export interface PooledFsTarget {
  cwd?: string;
  deviceId: string;
  gatewayUrl: string;
  onConnected?: () => void;
  poolOptions?: RbepPoolClientOptions;
  token: string;
  workspaceId?: string;
}

const toPoolTarget = (
  ctx: Pick<PooledFsTarget, 'deviceId' | 'gatewayUrl' | 'token' | 'workspaceId'>,
): PoolTarget => ({
  deviceId: ctx.deviceId,
  gatewayUrl: ctx.gatewayUrl,
  token: ctx.token,
  ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
});

export const pooledReadRemoteFiles = async (
  ctx: PooledFsTarget,
  paths: string[],
  options: {
    imageDir?: string;
    limit?: number;
    offset?: number;
    raw?: boolean;
  } = {},
): Promise<RemoteReadItemResult[]> => {
  const resolvedImageDir = options.imageDir ? path.resolve(options.imageDir) : undefined;
  if (isRbepPoolEnabled()) {
    try {
      const result = await requestWithPoolHost<RemoteReadItemResult[]>(
        {
          ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
          ...(resolvedImageDir ? { imageDir: resolvedImageDir } : {}),
          ...(options.limit !== undefined ? { limit: options.limit } : {}),
          ...(options.offset !== undefined ? { offset: options.offset } : {}),
          op: 'fs_read',
          paths,
          ...(options.raw ? { raw: true } : {}),
          target: toPoolTarget(ctx),
        },
        ctx.poolOptions,
      );
      ctx.onConnected?.();
      return result;
    } catch (error) {
      if (!isPoolUnavailableError(error)) throw error;
    }
  }

  return withRemoteFsSession(ctx, (client) =>
    readRemoteFiles(client, paths, {
      cwd: ctx.cwd,
      deviceId: ctx.deviceId,
      imageDir: resolvedImageDir,
      limit: options.limit,
      offset: options.offset,
      raw: options.raw,
    }),
  );
};

export const pooledEditRemoteFile = async (
  ctx: PooledFsTarget,
  targetPath: string,
  options: {
    dryRun?: boolean;
    newString: string;
    oldString: string;
    replaceAll?: boolean;
  },
): Promise<RemoteEditResult> => {
  if (isRbepPoolEnabled()) {
    try {
      const result = await requestWithPoolHost<RemoteEditResult>(
        {
          ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
          ...(options.dryRun ? { dryRun: true } : {}),
          newString: options.newString,
          oldString: options.oldString,
          op: 'fs_edit',
          path: targetPath,
          ...(options.replaceAll ? { replaceAll: true } : {}),
          target: toPoolTarget(ctx),
        },
        ctx.poolOptions,
      );
      ctx.onConnected?.();
      return result;
    } catch (error) {
      if (!isPoolUnavailableError(error)) throw error;
    }
  }

  return withRemoteFsSession(ctx, (client) =>
    editRemoteFile(client, targetPath, {
      cwd: ctx.cwd,
      dryRun: options.dryRun,
      newString: options.newString,
      oldString: options.oldString,
      replaceAll: options.replaceAll,
    }),
  );
};

export const pooledWriteRemoteFile = async (
  ctx: PooledFsTarget,
  targetPath: string,
  options: {
    append?: boolean;
    content?: string | Uint8Array;
    contentFilePath?: string;
    mkdir?: boolean;
  },
): Promise<RemoteWriteResult> => {
  const resolvedFilePath = options.contentFilePath
    ? path.resolve(options.contentFilePath)
    : undefined;

  if (isRbepPoolEnabled()) {
    try {
      const payloadField = resolvedFilePath
        ? { contentFilePath: resolvedFilePath }
        : {
            contentBase64: (typeof options.content === 'string'
              ? Buffer.from(options.content, 'utf8')
              : Buffer.from(options.content ?? '')
            ).toString('base64'),
          };
      const result = await requestWithPoolHost<RemoteWriteResult>(
        {
          ...(options.append ? { append: true } : {}),
          ...payloadField,
          ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
          ...(options.mkdir !== undefined ? { mkdir: options.mkdir } : {}),
          op: 'fs_write',
          path: targetPath,
          target: toPoolTarget(ctx),
        },
        ctx.poolOptions,
      );
      ctx.onConnected?.();
      return result;
    } catch (error) {
      if (!isPoolUnavailableError(error)) throw error;
    }
  }

  const fallbackContent = resolvedFilePath
    ? fs.readFileSync(resolvedFilePath)
    : (options.content ?? '');
  return withRemoteFsSession(ctx, (client) =>
    writeRemoteFile(client, targetPath, {
      append: options.append,
      content: fallbackContent,
      cwd: ctx.cwd,
      mkdir: options.mkdir,
    }),
  );
};

export const pooledCopyRemoteFile = async (
  ctx: PooledFsTarget,
  src: string,
  dst: string,
): Promise<RemoteCopyResult> => {
  // Resolve local relative paths on the caller side because the detached pool
  // host runs with its own working directory.
  const resolvedSrc = src.startsWith('remote:') ? src : path.resolve(src);
  const resolvedDst = dst.startsWith('remote:') ? dst : path.resolve(dst);

  if (isRbepPoolEnabled()) {
    try {
      const result = await requestWithPoolHost<RemoteCopyResult>(
        {
          ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
          dst: resolvedDst,
          op: 'fs_cp',
          src: resolvedSrc,
          target: toPoolTarget(ctx),
        },
        ctx.poolOptions,
      );
      ctx.onConnected?.();
      return result;
    } catch (error) {
      if (!isPoolUnavailableError(error)) throw error;
    }
  }

  return withRemoteFsSession(ctx, (client) =>
    copyRemoteFile(client, resolvedSrc, resolvedDst, { cwd: ctx.cwd }),
  );
};

export const pooledRemoteDeviceContext = async (
  options: RemoteDeviceContextOptions & { poolOptions?: RbepPoolClientOptions },
): Promise<RemoteAgentFilesViaFsResult> => {
  if (isRbepPoolEnabled()) {
    try {
      const token = typeof options.token === 'string' ? options.token : await options.token();
      return await requestWithPoolHost<RemoteAgentFilesViaFsResult>(
        {
          op: 'fs_context',
          ...(options.path ? { path: options.path } : {}),
          target: {
            deviceId: options.deviceId,
            gatewayUrl: options.gatewayUrl,
            token,
            ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
          },
        },
        options.poolOptions,
      );
    } catch (error) {
      if (!isPoolUnavailableError(error)) throw error;
    }
  }

  return runRemoteDeviceContext(options);
};

const writeStreamChunk = (stream: NodeJS.WriteStream, chunk: Buffer): Promise<void> => {
  if (stream.write(chunk)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      stream.off('drain', done);
      stream.off('close', done);
      stream.off('error', done);
      resolve();
    };
    stream.once('drain', done);
    stream.once('close', done);
    stream.once('error', done);
  });
};

const sendClientExecFrame = (socket: net.Socket, frame: PoolExecClientFrame) => {
  if (!socket.destroyed && socket.writable) {
    socket.write(`${JSON.stringify(frame)}\n`);
  }
};

const attachPooledTerminal = (socket: net.Socket, useTty: boolean): (() => void) => {
  const wasRaw = Boolean(process.stdin.isTTY && (process.stdin as NodeJS.ReadStream).isRaw);

  const onStdinData = (chunk: Buffer) => {
    sendClientExecFrame(socket, { data: chunk.toString('base64'), kind: 'stdin' });
  };
  const onStdinEnd = () => sendClientExecFrame(socket, { kind: 'stdin_eof' });
  const onResize = () =>
    sendClientExecFrame(socket, {
      cols: process.stdout.columns || 80,
      kind: 'resize',
      rows: process.stdout.rows || 24,
    });
  const onSigInt = () => sendClientExecFrame(socket, { kind: 'signal', signal: 'INT' });
  const onSigTerm = () => sendClientExecFrame(socket, { kind: 'signal', signal: 'TERM' });

  if (useTty && process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdout.on('resize', onResize);
  } else {
    process.on('SIGINT', onSigInt);
    process.on('SIGTERM', onSigTerm);
  }
  process.stdin.resume();
  process.stdin.on('data', onStdinData);
  process.stdin.on('end', onStdinEnd);

  return () => {
    process.stdin.off('data', onStdinData);
    process.stdin.off('end', onStdinEnd);
    process.stdout.off('resize', onResize);
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
    if (useTty && process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(wasRaw);
      } catch {
        // ignore
      }
    }
    process.stdin.pause();
  };
};

/**
 * Runs a remote command through the local RBEP pool host when enabled, falling
 * back transparently to a direct `runRemoteDeviceExec` connection if the pool
 * host is disabled or unavailable.
 */
export const pooledRunRemoteDeviceExec = async (
  options: RemoteDeviceExecOptions & { poolOptions?: RbepPoolClientOptions },
): Promise<number> => {
  if (!isRbepPoolEnabled()) {
    return runRemoteDeviceExec(options);
  }

  const useTty = options.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const wantAgentFiles = shouldRequestAgentFiles(useTty, options.agentFiles);
  const token = typeof options.token === 'string' ? options.token : await options.token();

  let opened: { response: PoolResponse; rest: string; socket: net.Socket };
  try {
    await ensurePoolHost(options.poolOptions);
    const req: PoolRequest = {
      ...(wantAgentFiles ? { agentFilesSessionKey: resolveAgentFilesSessionKey() } : {}),
      argv: options.argv,
      ...(options.credentialTicket ? { credentialTicket: options.credentialTicket } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.env ? { env: options.env } : {}),
      op: 'exec',
      target: {
        deviceId: options.deviceId,
        gatewayUrl: options.gatewayUrl,
        token,
        ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      },
      ...(useTty
        ? { tty: { cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 } }
        : {}),
      wantAgentFiles,
    };
    try {
      opened = await openPoolRequest(req, options.poolOptions);
    } catch (error) {
      if (!isPoolUnavailableError(error)) throw error;
      await ensurePoolHost(options.poolOptions);
      opened = await openPoolRequest(req, options.poolOptions);
    }
  } catch (error) {
    if (isPoolUnavailableError(error)) {
      return runRemoteDeviceExec({ ...options, token });
    }
    throw error;
  }

  const { response, rest, socket } = opened;
  if (!response.ok) {
    socket.destroy();
    if (response.code === 'host_unavailable' || response.code === 'stopping') {
      return runRemoteDeviceExec({ ...options, token });
    }
    throw new RbepPoolClientError(response.code, response.error);
  }

  options.onConnected?.();

  const effectiveTimeoutMs = resolveEffectiveRemoteExecTimeoutMs({
    timeoutMs: options.timeoutMs,
    useTty,
  });

  return new Promise<number>((resolve) => {
    let settled = false;
    let buffer = rest;
    let exitCode = 1;
    let writeChain = Promise.resolve();
    const cleanupTerminal = attachPooledTerminal(socket, useTty);
    // eslint-disable-next-line prefer-const
    let timeoutController: ReturnType<typeof startRemoteExecTimeout> | undefined;

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      const timedOut = timeoutController?.didTimeout() ?? false;
      timeoutController?.clear();
      cleanupTerminal();
      socket.destroy();
      const finalCode = timedOut ? REMOTE_EXEC_TIMEOUT_EXIT_CODE : code;
      void writeChain.finally(() => resolve(finalCode));
    };

    timeoutController = startRemoteExecTimeout({
      onForceClose: () => finish(REMOTE_EXEC_TIMEOUT_EXIT_CODE),
      onSignal: (signal) => sendClientExecFrame(socket, { kind: 'signal', signal }),
      onTimeoutMessage: (message) => {
        writeChain = writeChain.then(() =>
          writeStreamChunk(process.stderr, Buffer.from(message, 'utf8')),
        );
      },
      timeoutMs: effectiveTimeoutMs,
    });

    const handleFrameLine = (line: string) => {
      if (!line) return;
      let frame: PoolExecServerFrame;
      try {
        frame = JSON.parse(line) as PoolExecServerFrame;
      } catch {
        return;
      }

      switch (frame.kind) {
        case 'stdout': {
          const chunk = Buffer.from(frame.data, 'base64');
          writeChain = writeChain.then(() => writeStreamChunk(process.stdout, chunk));
          break;
        }
        case 'stderr': {
          const chunk = Buffer.from(frame.data, 'base64');
          writeChain = writeChain.then(() => writeStreamChunk(process.stderr, chunk));
          break;
        }
        case 'agent_files': {
          let text = frame.rendered;
          if (text === undefined) {
            const raw = Buffer.from(frame.data, 'base64');
            const decoded = decodeAgentFilesResponse(raw);
            if (decoded) {
              text = renderAgentFiles(decoded, {
                deviceId: options.deviceId,
                sessionKey: resolveAgentFilesSessionKey(),
              });
            }
          }
          if (text) {
            writeChain = writeChain.then(() =>
              writeStreamChunk(process.stderr, Buffer.from(text, 'utf8')),
            );
          }
          break;
        }
        case 'exited': {
          exitCode = frame.code;
          if (frame.closeMessage) {
            const msg = `remote exec closed: ${frame.closeMessage}\n`;
            writeChain = writeChain.then(() =>
              writeStreamChunk(process.stderr, Buffer.from(msg, 'utf8')),
            );
          }
          finish(exitCode);
          break;
        }
      }
    };

    const drain = () => {
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        handleFrameLine(line);
        nl = buffer.indexOf('\n');
      }
    };

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      drain();
    });
    socket.once('close', () => finish(exitCode));
    socket.once('error', () => finish(exitCode));
    drain();
  });
};
