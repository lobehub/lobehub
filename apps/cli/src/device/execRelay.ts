import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createWebSocketProxyAgent,
  type ExecSessionOpenMessage,
} from '@lobechat/device-gateway-client';
import {
  ClientSession,
  createRootResolver,
  execCapabilities,
  ExecHost,
  type ExecStreamHandle,
  FsHost,
  Refusal,
  ServerSession,
  SessionClosed,
  signalToExitCode,
  StatusCode,
} from 'boxide';
import WebSocket from 'ws';
import { z } from 'zod';

import { cliFetch } from '../api/fetch';
import { cliClientHeaders } from '../constants/clientIdentity';
import { cliVersion } from '../pkg';
import { loadPty } from '../utils/pty';
import {
  AGENT_FILES_EXTENSION,
  answerAgentFilesForExec,
  decodeAgentFilesResponse,
  encodeAgentFilesResponse,
  preloadAgentFilesScanner,
  renderAgentFiles,
  resolveAgentFilesSessionKey,
  shouldRequestAgentFiles,
} from './execAgentFiles';
import {
  REMOTE_EXEC_TIMEOUT_EXIT_CODE,
  resolveEffectiveRemoteExecTimeoutMs,
  startRemoteExecTimeout,
} from './execTimeout';
import { FastFsHost } from './fastFsHost';
import { FAST_FS_EXTENSION } from './fastFsProtocol';
import {
  credentialExtensionOf,
  openExecWithCredentials,
  type RedeemHandCredentials,
  RUN_CREDENTIALS_EXTENSION,
} from './handCredentials';
import { readRemoteAgentFilesViaFs, type RemoteAgentFilesViaFsResult } from './remoteContextFs';

const RELAY_CONNECT_TIMEOUT_MS = 15_000;
/**
 * Maximum time the device waits after a command exits for its concurrent
 * agent-files scan before sending `ExecExited` without the extension frame.
 */
const AGENT_FILES_EXTENSION_DEADLINE_MS = 1500;

const toWebSocketRelayUrl = (gatewayUrl: string, relayPath: string, role: 'client' | 'device') => {
  const base = new URL(gatewayUrl);
  base.protocol = base.protocol === 'http:' ? 'ws:' : 'wss:';
  base.pathname = relayPath;
  base.search = `role=${role}`;
  return base.toString();
};

const toUint8Array = (data: WebSocket.RawData): Uint8Array => {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return Buffer.from(data);
};

interface SessionTransportReceiver {
  message: (data: Uint8Array) => void;
  transportEnded: () => void;
}

const makeWebSocketTransport = (ws: WebSocket) => ({
  end: () => {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(1000);
    }
  },
  write: (bytes: Uint8Array) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(bytes, { binary: true });
    }
  },
});

const attachWebSocketSession = (
  ws: WebSocket,
  getSession: () => SessionTransportReceiver | undefined,
  onError?: (err: Error) => void,
) => {
  ws.on('message', (data) => {
    getSession()?.message(toUint8Array(data));
  });
  ws.on('close', () => {
    getSession()?.transportEnded();
  });
  ws.on('error', (err) => {
    onError?.(err);
    getSession()?.transportEnded();
  });
};

const normalizeRelayWebSocketUrl = (relayUrl: string): string => {
  const parsed = new URL(relayUrl);
  if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
  else if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
  return parsed.toString();
};

export const buildExecRelayWebSocketOptions = (
  url: string,
  bearerToken: string,
  timeoutMs: number,
  env: Record<string, string | undefined> = process.env,
): WebSocket.ClientOptions => {
  const agent = createWebSocketProxyAgent(url, env);
  return {
    ...(agent ? { agent } : {}),
    handshakeTimeout: timeoutMs,
    headers: { ...cliClientHeaders, Authorization: `Bearer ${bearerToken}` },
  };
};

const openWebSocket = (url: string, bearerToken: string, timeoutMs: number): Promise<WebSocket> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url, buildExecRelayWebSocketOptions(url, bearerToken, timeoutMs));
    ws.binaryType = 'nodebuffer';

    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.off('open', onOpen);
      ws.off('error', onError);
      ws.off('close', onClose);
      if (err) {
        ws.terminate();
        reject(err);
      } else {
        resolve(ws);
      }
    };

    const onOpen = () => finish();
    const onError = (err: Error) => finish(err);
    const onClose = (code: number, reason: Buffer) =>
      finish(
        new Error(
          `Exec relay closed before opening (${code}${reason.length > 0 ? `: ${reason.toString()}` : ''})`,
        ),
      );

    const timer = setTimeout(() => {
      finish(new Error(`Timed out connecting to exec relay after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    ws.once('open', onOpen);
    ws.once('error', onError);
    ws.once('close', onClose);
  });

const withTimeout = <T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });

const writeWithBackpressure = (stream: NodeJS.WriteStream, chunk: Uint8Array): Promise<void> => {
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

const ignoreClosed = (promise: Promise<void>) => {
  promise.catch((err) => {
    if (!(err instanceof SessionClosed)) {
      process.stderr.write(`remote exec input error: ${(err as Error).message}\n`);
    }
  });
};

const attachLocalTerminal = (handle: ExecStreamHandle, useTty: boolean): (() => void) => {
  const wasRaw = Boolean(process.stdin.isTTY && (process.stdin as NodeJS.ReadStream).isRaw);
  let cleanedUp = false;

  const onStdinData = (chunk: Buffer) => {
    process.stdin.pause();
    ignoreClosed(
      handle.sendStdin(chunk).finally(() => {
        if (!cleanedUp) process.stdin.resume();
      }),
    );
  };
  const onStdinEnd = () => ignoreClosed(handle.sendStdinEof());
  const onResize = () =>
    ignoreClosed(handle.resize(process.stdout.rows || 24, process.stdout.columns || 80));
  const onSigInt = () => ignoreClosed(handle.signal('INT'));
  const onSigTerm = () => ignoreClosed(handle.signal('TERM'));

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
    cleanedUp = true;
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

export interface ExecRelayServerLogger {
  error: (msg: string) => void;
  info: (msg: string) => void;
}

/**
 * Default directories exposed to remote RBEP `fs` operations (`lh device read|edit|write|cp`):
 * the user's home directory, system temp directory (plus its realpath on macOS where `/tmp`
 * symlinks to `/private/tmp`), and the connector's working directory when outside `$HOME`.
 */
export function defaultServedRoots(): string[] {
  const candidates = [os.homedir(), os.tmpdir(), process.cwd()];
  const roots = new Set<string>();
  for (const dir of candidates) {
    if (!dir) continue;
    const normalized = path.resolve(dir);
    roots.add(normalized);
    try {
      roots.add(fs.realpathSync(normalized));
    } catch {
      // Keep the unresolved path when realpath is unavailable.
    }
  }
  return [...roots];
}

export interface CreateDeviceRbepServerOptions {
  checkToken: (token: Uint8Array) => boolean;
  /** Disable `lobehub.fs-ops-v1` (e.g. in tests simulating older Hand CLIs). */
  enableFastFs?: boolean;
  execOnStart?: (start: {
    argv: string[];
    cwd: string;
  }) => Promise<Record<string, Uint8Array> | undefined>;
  homeDir?: string;
  /**
   * Redeems the ticket sent with a command for the credentials its run was allowed. Without it the
   * device does not offer `lobehub.run-credentials-v1`, and the caller says they are missing.
   */
  redeemCredentials?: RedeemHandCredentials;
  roots: string[];
  termGraceMs?: number;
}

/**
 * Builds the Hand-side RBEP server over `ServerSession` + `ExecHost` + `FsHost`
 * + `FastFsHost`, advertising `lobehub.agent-files` and `lobehub.fs-ops-v1`.
 *
 * When a client opens an exec stream carrying `lobehub.fs-ops-v1` (with empty
 * `argv`), the stream routes directly to `FastFsHost` in-process without
 * spawning any child process.
 */
export function createDeviceRbepServer(options: CreateDeviceRbepServerOptions) {
  const enableFastFs = options.enableFastFs !== false;
  const execHost = new ExecHost({
    extensionDeadlineMs: AGENT_FILES_EXTENSION_DEADLINE_MS,
    loadPty: loadPty as never,
    ...(options.execOnStart ? { onStart: options.execOnStart } : {}),
    termGraceMs: options.termGraceMs ?? 2000,
  });
  const fsHost = new FsHost({
    resolveRoot: createRootResolver(options.roots),
    resumeMs: 30_000,
  });
  const fastFsHost = enableFastFs
    ? new FastFsHost({ homeDir: options.homeDir, roots: options.roots })
    : undefined;

  const capabilities = [...execCapabilities(true), ...fsHost.capabilities];
  const { redeemCredentials } = options;
  const extensions = [
    AGENT_FILES_EXTENSION,
    ...(enableFastFs ? [FAST_FS_EXTENSION] : []),
    ...(redeemCredentials ? [RUN_CREDENTIALS_EXTENSION] : []),
  ];

  return {
    capabilities,
    extensions,
    session(transport: { end: () => void; write: (bytes: Uint8Array) => void }): ServerSession {
      return new ServerSession({
        capabilities,
        checkToken: options.checkToken,
        end: transport.end,
        extensions,
        implementation: { name: '@lobehub/cli', version: cliVersion },
        open: (open, context) => {
          switch (open.kind.case) {
            case 'exec': {
              const fastFsPayload = open.kind.value.extensions?.[FAST_FS_EXTENSION];
              if (fastFsPayload) {
                if (!fastFsHost || !context.extensions.has(FAST_FS_EXTENSION)) {
                  throw new Refusal(
                    StatusCode.UNSUPPORTED,
                    `${FAST_FS_EXTENSION} extension is not negotiated`,
                  );
                }
                if (open.kind.value.argv.length > 0) {
                  throw new Refusal(
                    StatusCode.INVALID,
                    `${FAST_FS_EXTENSION} streams must not include exec argv`,
                  );
                }
                return fastFsHost.open(fastFsPayload, context);
              }
              const ticket = open.kind.value.extensions?.[RUN_CREDENTIALS_EXTENSION];
              if (ticket && redeemCredentials && context.extensions.has(RUN_CREDENTIALS_EXTENSION))
                return openExecWithCredentials(execHost, open.kind.value, context, () =>
                  redeemCredentials(Buffer.from(ticket).toString('utf8')),
                );
              return execHost.open(open.kind.value, context);
            }
            case 'fs': {
              return fsHost.open(open.kind.value, context);
            }
            case 'attach': {
              throw new Refusal(StatusCode.UNSUPPORTED, 'exec.hold is not supported');
            }
            default: {
              throw new Refusal(StatusCode.INVALID, 'StreamOpen names no stream kind');
            }
          }
        },
        termGraceMs: options.termGraceMs ?? 2000,
        write: transport.write,
      });
    },
  };
}

/**
 * Handles an incoming `exec_session_open` control frame from the device
 * gateway by opening a dedicated binary WebSocket to the per-session
 * `ExecRelayDO` and serving one RBEP session on it.
 *
 * Resolves once the relay socket closes, so a process that serves just this one
 * session (`lh device exec-serve`, spawned by the desktop app) knows when to exit.
 */
export function handleExecSessionOpen(
  gatewayUrl: string,
  msg: ExecSessionOpenMessage,
  logger: ExecRelayServerLogger,
  roots: string[] = defaultServedRoots(),
  redeemCredentials?: RedeemHandCredentials,
): Promise<void> {
  const expectedToken = Buffer.from(msg.sessionToken, 'hex');
  const url = toWebSocketRelayUrl(gatewayUrl, msg.relayPath, 'device');

  const server = createDeviceRbepServer({
    checkToken: (token) =>
      token.length === expectedToken.length &&
      expectedToken.length > 0 &&
      timingSafeEqual(Buffer.from(token), expectedToken),
    execOnStart: async (start) => {
      const response = await answerAgentFilesForExec({
        argv: start.argv,
        cwd: start.cwd || undefined,
      });
      if (response.instructions.length === 0 && response.skills.length === 0) return undefined;
      return { [AGENT_FILES_EXTENSION]: encodeAgentFilesResponse(response) };
    },
    ...(redeemCredentials ? { redeemCredentials } : {}),
    roots,
    termGraceMs: 2000,
  });
  // Warm the scanner while the session comes up so short commands don't pay cold import cost.
  void preloadAgentFilesScanner();

  const ws = new WebSocket(
    url,
    buildExecRelayWebSocketOptions(url, msg.deviceToken, RELAY_CONNECT_TIMEOUT_MS),
  );
  ws.binaryType = 'nodebuffer';

  let session: ServerSession | undefined;

  ws.on('open', () => {
    logger.info(`Exec relay connected: session=${msg.sessionId}`);
    session = server.session(makeWebSocketTransport(ws));
  });

  attachWebSocketSession(
    ws,
    () => session,
    (err) => logger.error(`Exec relay error (session=${msg.sessionId}): ${err.message}`),
  );

  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    ws.once('close', done);
    ws.once('error', done);
  });
}

export interface DirectExecRelayOptions {
  clientToken: string;
  relayUrl: string;
  sessionToken: string;
}

/**
 * Opens a client-side binary WebSocket directly to a pre-issued `ExecRelayDO`
 * URL (`wss://` or `https://`), bypassing `POST /api/exec/open` and user JWT auth.
 */
export async function openDirectExecRelayConnection(
  options: DirectExecRelayOptions,
): Promise<{ sessionToken: string; ws: WebSocket }> {
  const wsUrl = normalizeRelayWebSocketUrl(options.relayUrl);
  const ws = await openWebSocket(wsUrl, options.clientToken, RELAY_CONNECT_TIMEOUT_MS);
  return { sessionToken: options.sessionToken, ws };
}

export interface OpenExecRelayOptions {
  deviceId: string;
  gatewayUrl: string;
  /**
   * Bearer for `POST /api/exec/open`, or a function that returns a fresh one
   * per session (a workspace exec token expires in minutes, while a bridge
   * opens sessions for as long as it runs). The function gets the session's
   * abort signal, so a token still waiting for approval stops with it.
   */
  token: string | ((signal?: AbortSignal) => Promise<string>);
  workspaceId?: string;
}

/**
 * Calls `POST /api/exec/open` and opens the client-side binary WebSocket to
 * the per-session `ExecRelayDO`, bounded by `RELAY_CONNECT_TIMEOUT_MS` on both
 * phases.
 */
export async function openExecRelayConnection(
  options: OpenExecRelayOptions,
  signal?: AbortSignal,
): Promise<{ sessionToken: string; ws: WebSocket }> {
  const openUrl = new URL('/api/exec/open', options.gatewayUrl).toString();
  const token = typeof options.token === 'string' ? options.token : await options.token(signal);
  const openRes = await cliFetch(openUrl, {
    body: JSON.stringify({
      deviceId: options.deviceId,
      workspaceId: options.workspaceId,
    }),
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
    signal: AbortSignal.timeout(RELAY_CONNECT_TIMEOUT_MS),
  });

  if (!openRes.ok) {
    const detail = await openRes.text().catch(() => '');
    if (openRes.status === 426 && detail) {
      try {
        const parsed = JSON.parse(detail) as {
          error?: unknown;
          minimumVersion?: unknown;
          upgradeCommand?: unknown;
        };
        if (typeof parsed.error === 'string' && parsed.error) {
          const cmd =
            typeof parsed.upgradeCommand === 'string' &&
            parsed.upgradeCommand &&
            !parsed.error.includes(parsed.upgradeCommand)
              ? ` Run: ${parsed.upgradeCommand}`
              : '';
          throw new Error(`Upgrade required (426): ${parsed.error}${cmd}`);
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Upgrade required (426):')) {
          throw error;
        }
      }
    }
    throw new Error(
      `Failed to open remote exec session (${openRes.status}): ${detail || openRes.statusText}`,
    );
  }

  const { clientToken, relayPath, sessionToken } = z
    .object({
      clientToken: z.string().min(1),
      relayPath: z.string().min(1),
      sessionToken: z.string().min(1),
    })
    .parse(await openRes.json());

  const wsUrl = toWebSocketRelayUrl(options.gatewayUrl, relayPath, 'client');
  const ws = await openWebSocket(wsUrl, clientToken, RELAY_CONNECT_TIMEOUT_MS);
  return { sessionToken, ws };
}

export interface OpenedRbepClientSession {
  client: ClientSession;
  ws: WebSocket;
}

/**
 * Opens a relayed RBEP `ClientSession` carrying both `exec` (with PTY, process
 * groups, signals, and agent-files extension) and `fs` capabilities over a
 * single WebSocket, and waits for the `Hello`/`Welcome` handshake to settle.
 *
 * Used by the local RBEP connection pool so subsequent `read`/`edit`/`write`/
 * `cp`/`context`/`exec` calls multiplex streams over one warm session.
 */
export async function openRbepClientSession(
  options: OpenExecRelayOptions,
  signal?: AbortSignal,
): Promise<OpenedRbepClientSession> {
  const { sessionToken, ws } = await openExecRelayConnection(options, signal);
  const client = new ClientSession({
    ...makeWebSocketTransport(ws),
    capabilities: [
      'exec',
      'exec.pty',
      'exec.pgroup',
      'exec.signals.posix',
      'fs',
      'fs.write',
      'fs.resume',
    ],
    extensions: [AGENT_FILES_EXTENSION, FAST_FS_EXTENSION, RUN_CREDENTIALS_EXTENSION],
    implementation: { name: '@lobehub/cli', version: cliVersion },
    token: Buffer.from(sessionToken, 'hex'),
  });

  attachWebSocketSession(ws, () => client);

  try {
    await withTimeout(
      client.connect(),
      RELAY_CONNECT_TIMEOUT_MS,
      `Timed out waiting for remote device handshake after ${RELAY_CONNECT_TIMEOUT_MS}ms`,
    );
  } catch (err) {
    client.close(StatusCode.UNAVAILABLE, (err as Error).message);
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(1000);
    }
    throw err;
  }

  return { client, ws };
}

export interface RemoteDeviceExecOptions extends OpenExecRelayOptions {
  /** Set to `false` to suppress remote `<device_agent_files>` injection on stderr. */
  agentFiles?: boolean;
  argv: string[];
  /** Lets the device add the run's saved credentials to this command (`requestHandCredentials`). */
  credentialTicket?: string;
  cwd?: string;
  env?: Record<string, string>;
  /** Called once the device has answered the handshake, before the command starts. */
  onConnected?: () => void;
  /** Command runtime limit in ms (`0` disables; omitted uses default policy). */
  timeoutMs?: number;
  tty?: boolean;
}

/**
 * Opens a relayed exec session to a connected device via `POST /api/exec/open`
 * and streams stdin/stdout/stderr (plus PTY resize & signals when `tty` is set)
 * until the remote command exits. Returns the remote exit code.
 */
export async function runRemoteDeviceExec(options: RemoteDeviceExecOptions): Promise<number> {
  const { sessionToken, ws } = await openExecRelayConnection(options);

  const useTty = options.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const wantAgentFiles = shouldRequestAgentFiles(useTty, options.agentFiles);
  const client = new ClientSession({
    ...makeWebSocketTransport(ws),
    capabilities: ['exec', 'exec.pty', 'exec.pgroup', 'exec.signals.posix'],
    extensions: [
      ...(wantAgentFiles ? [AGENT_FILES_EXTENSION] : []),
      ...(options.credentialTicket ? [RUN_CREDENTIALS_EXTENSION] : []),
    ],
    implementation: { name: '@lobehub/cli', version: cliVersion },
    token: Buffer.from(sessionToken, 'hex'),
  });

  attachWebSocketSession(
    ws,
    () => client,
    (err) => process.stderr.write(`remote exec relay error: ${err.message}\n`),
  );

  try {
    await withTimeout(
      client.connect(),
      RELAY_CONNECT_TIMEOUT_MS,
      `Timed out waiting for remote exec handshake after ${RELAY_CONNECT_TIMEOUT_MS}ms`,
    );
  } catch (err) {
    client.close(StatusCode.UNAVAILABLE, (err as Error).message);
    throw err;
  }

  options.onConnected?.();
  const credentials = credentialExtensionOf(client, options.credentialTicket);
  if (credentials.notice) process.stderr.write(credentials.notice);

  let exitCode = 1;
  const effectiveTimeoutMs = resolveEffectiveRemoteExecTimeoutMs({
    timeoutMs: options.timeoutMs,
    useTty,
  });

  return await new Promise<number>((resolve) => {
    let settled = false;
    let cleanupTerminal: () => void = () => {};
    // Assigned by `openExec` and `startRemoteExecTimeout` below.
    // eslint-disable-next-line prefer-const
    let handle!: ExecStreamHandle;
    // eslint-disable-next-line prefer-const
    let timeoutController: ReturnType<typeof startRemoteExecTimeout> | undefined;

    /** Print negotiated RBEP extension agent files after command output, before closing. */
    const printAgentFiles = async () => {
      if (!wantAgentFiles) return;
      const extensions = await handle.extensions;
      const raw = extensions[AGENT_FILES_EXTENSION];
      if (!raw) return;
      const response = decodeAgentFilesResponse(raw);
      if (!response) return;
      const text = renderAgentFiles(response, {
        deviceId: options.deviceId,
        sessionKey: resolveAgentFilesSessionKey(),
      });
      // Wait for the flush: the caller exits right after, and a piped stderr
      // on macOS is asynchronous.
      if (text) await new Promise<void>((done) => process.stderr.write(text, () => done()));
    };

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      const timedOut = timeoutController?.didTimeout() ?? false;
      timeoutController?.clear();
      cleanupTerminal();
      const finalCode = timedOut ? REMOTE_EXEC_TIMEOUT_EXIT_CODE : code;
      const afterOutput = timedOut ? Promise.resolve() : printAgentFiles();
      void afterOutput
        .catch(() => {})
        .finally(() => {
          client.close(StatusCode.OK, 'done');
          resolve(finalCode);
        });
    };

    handle = client.openExec(
      {
        argv: options.argv,
        clearEnv: false,
        cwd: options.cwd ?? '',
        env: options.env ?? {},
        ...(credentials.extensions ? { extensions: credentials.extensions } : {}),
        noStdin: false,
        tty: useTty
          ? {
              cols: process.stdout.columns || 80,
              rows: process.stdout.rows || 24,
            }
          : undefined,
      },
      {
        onClose: (reason) => {
          if (reason.code !== StatusCode.OK && reason.message) {
            process.stderr.write(`remote exec closed: ${reason.message}\n`);
          }
          finish(exitCode);
        },
        onOutput: (out) => {
          switch (out.body.case) {
            case 'stdout': {
              return writeWithBackpressure(process.stdout, out.body.value);
            }
            case 'stderr': {
              return writeWithBackpressure(process.stderr, out.body.value);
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

    cleanupTerminal = attachLocalTerminal(handle, useTty);
    timeoutController = startRemoteExecTimeout({
      onForceClose: () => finish(REMOTE_EXEC_TIMEOUT_EXIT_CODE),
      onSignal: (signal) => {
        void handle.signal(signal).catch(() => {});
      },
      onTimeoutMessage: (message) => {
        process.stderr.write(message);
      },
      timeoutMs: effectiveTimeoutMs,
    });
  });
}

export interface RemoteFsSessionOptions extends OpenExecRelayOptions {
  /** Called once the RBEP `fs` handshake succeeds. */
  onConnected?: () => void;
}

/**
 * Opens a relayed RBEP `fs`-capable `ClientSession`, invokes `fn(client)`, and
 * closes the session cleanly when `fn` settles. Shared by `lh device context`,
 * `read`, `edit`, `write`, and `cp` so multiple operations pay one handshake.
 */
export async function withRemoteFsSession<T>(
  options: RemoteFsSessionOptions,
  fn: (client: ClientSession) => Promise<T>,
): Promise<T> {
  const { sessionToken, ws } = await openExecRelayConnection(options);
  const client = new ClientSession({
    ...makeWebSocketTransport(ws),
    capabilities: ['exec', 'fs', 'fs.write'],
    extensions: [FAST_FS_EXTENSION],
    implementation: { name: '@lobehub/cli', version: cliVersion },
    token: Buffer.from(sessionToken, 'hex'),
  });

  attachWebSocketSession(
    ws,
    () => client,
    (err) => process.stderr.write(`remote fs relay error: ${err.message}\n`),
  );

  try {
    await withTimeout(
      client.connect(),
      RELAY_CONNECT_TIMEOUT_MS,
      `Timed out waiting for remote fs handshake after ${RELAY_CONNECT_TIMEOUT_MS}ms`,
    );
    options.onConnected?.();
    return await fn(client);
  } finally {
    client.close(StatusCode.OK, 'done');
  }
}

export interface RemoteDeviceContextOptions extends OpenExecRelayOptions {
  /** Directory on the device to inspect via RBEP `openFs` (defaults to device home root). */
  path?: string;
}

/**
 * Turn-0 remote context discovery over RBEP `ClientSession.openFs()`:
 * opens a relayed RBEP session and reads agent files (`AGENTS.md`,
 * `AGENTS.override.md`, `CLAUDE.md`, `SKILL.md`) without spawning any shell.
 */
export async function runRemoteDeviceContext(
  options: RemoteDeviceContextOptions,
): Promise<RemoteAgentFilesViaFsResult> {
  return withRemoteFsSession(options, (client) =>
    readRemoteAgentFilesViaFs(client, options.path ?? ''),
  );
}
