import { timingSafeEqual } from 'node:crypto';
import os from 'node:os';

import type { ExecSessionOpenMessage } from '@lobechat/device-gateway-client';
import {
  ClientSession,
  createRootResolver,
  type ExecStreamHandle,
  ExecutorServer,
  SessionClosed,
  signalToExitCode,
  StatusCode,
} from 'boxide-js';
import WebSocket from 'ws';

import { cliVersion } from '../pkg';
import { loadPty } from '../utils/pty';
import {
  AGENT_FILES_CAPABILITY,
  type AgentFilesRequest,
  type AgentFilesResponse,
  answerAgentFilesRequest,
  parseAgentFilesRequest,
  parseAgentFilesResponse,
  preloadAgentFilesScanner,
  renderAgentFiles,
  resolveAgentFilesSessionKey,
  shouldRequestAgentFiles,
} from './execAgentFiles';

const RELAY_CONNECT_TIMEOUT_MS = 15_000;
/**
 * How long after asking a finished command still waits for its agent files.
 * The scan runs alongside the command, so a long command never waits; a slow
 * disk only skips them this time.
 */
const AGENT_FILES_WAIT_MS = 2000;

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

/**
 * RBEP speaks binary frames only. Text frames carry the agent-files side
 * channel (see `execAgentFiles`) and must never reach the RBEP decoder.
 */
const attachWebSocketSession = (
  ws: WebSocket,
  getSession: () => SessionTransportReceiver | undefined,
  onError?: (err: Error) => void,
  onText?: (text: string) => void,
) => {
  ws.on('message', (data, isBinary) => {
    if (!isBinary) {
      onText?.(Buffer.isBuffer(data) ? data.toString('utf8') : String(data));
      return;
    }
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

const openWebSocket = (url: string, bearerToken: string, timeoutMs: number): Promise<WebSocket> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      handshakeTimeout: timeoutMs,
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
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
  roots: string[] = [os.homedir()],
): Promise<void> {
  const expectedToken = Buffer.from(msg.sessionToken, 'hex');
  const url = toWebSocketRelayUrl(gatewayUrl, msg.relayPath, 'device');

  /** Set once the peer's Hello passed the session token; text frames wait for it. */
  let authenticated = false;
  let agentFilesAnswered = false;

  const server = new ExecutorServer({
    checkToken: (token) => {
      const ok =
        token.length === expectedToken.length &&
        expectedToken.length > 0 &&
        timingSafeEqual(Buffer.from(token), expectedToken);
      if (ok) authenticated = true;
      return ok;
    },
    exec: { loadPty: loadPty as never, termGraceMs: 2000 },
    fs: {
      resolveRoot: createRootResolver(roots),
      resumeMs: 30_000,
    },
    implementation: { name: '@lobehub/cli', version: cliVersion },
  });
  // `ExecutorServer` grants from this array in every session's Hello, so a
  // client that asks for agent files learns this device can answer.
  server.capabilities.push(AGENT_FILES_CAPABILITY);
  // Load the scanner while the session comes up: a cold load must not eat
  // the time a short command leaves for its answer.
  void preloadAgentFilesScanner();

  const ws = new WebSocket(url, {
    handshakeTimeout: RELAY_CONNECT_TIMEOUT_MS,
    headers: { Authorization: `Bearer ${msg.deviceToken}` },
  });
  ws.binaryType = 'nodebuffer';

  let session: ReturnType<ExecutorServer['session']> | undefined;

  ws.on('open', () => {
    logger.info(`Exec relay connected: session=${msg.sessionId}`);
    session = server.session(makeWebSocketTransport(ws));
  });

  attachWebSocketSession(
    ws,
    () => session,
    (err) => logger.error(`Exec relay error (session=${msg.sessionId}): ${err.message}`),
    (text) => {
      // Only the peer that proved the session token gets an answer, once per session.
      if (!authenticated || agentFilesAnswered) return;
      const request = parseAgentFilesRequest(text);
      if (!request) return;
      agentFilesAnswered = true;
      answerAgentFilesRequest(request)
        .then((response) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(response));
        })
        .catch((err: Error) =>
          logger.error(`Agent files error (session=${msg.sessionId}): ${err.message}`),
        );
    },
  );

  return new Promise<void>((resolve) => {
    ws.once('close', () => resolve());
  });
}

export interface OpenExecRelayOptions {
  deviceId: string;
  gatewayUrl: string;
  token: string;
  workspaceId?: string;
}

/**
 * Calls `POST /api/exec/open` and opens the client-side binary WebSocket to
 * the per-session `ExecRelayDO`, bounded by `RELAY_CONNECT_TIMEOUT_MS` on both
 * phases.
 */
export async function openExecRelayConnection(
  options: OpenExecRelayOptions,
): Promise<{ sessionToken: string; ws: WebSocket }> {
  const openUrl = new URL('/api/exec/open', options.gatewayUrl).toString();
  const openRes = await fetch(openUrl, {
    body: JSON.stringify({
      deviceId: options.deviceId,
      workspaceId: options.workspaceId,
    }),
    headers: {
      'Authorization': `Bearer ${options.token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
    signal: AbortSignal.timeout(RELAY_CONNECT_TIMEOUT_MS),
  });

  if (!openRes.ok) {
    const detail = await openRes.text().catch(() => '');
    throw new Error(
      `Failed to open remote exec session (${openRes.status}): ${detail || openRes.statusText}`,
    );
  }

  const { clientToken, relayPath, sessionToken } = (await openRes.json()) as {
    clientToken: string;
    relayPath: string;
    sessionToken: string;
  };

  const wsUrl = toWebSocketRelayUrl(options.gatewayUrl, relayPath, 'client');
  const ws = await openWebSocket(wsUrl, clientToken, RELAY_CONNECT_TIMEOUT_MS);
  return { sessionToken, ws };
}

export interface RemoteDeviceExecOptions extends OpenExecRelayOptions {
  argv: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Called once the device has answered the handshake, before the command starts. */
  onConnected?: () => void;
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
  const wantAgentFiles = shouldRequestAgentFiles(useTty);
  const client = new ClientSession({
    ...makeWebSocketTransport(ws),
    capabilities: [
      'exec',
      'exec.pty',
      'exec.pgroup',
      'exec.signals.posix',
      ...(wantAgentFiles ? [AGENT_FILES_CAPABILITY] : []),
    ],
    implementation: { name: '@lobehub/cli', version: cliVersion },
    token: Buffer.from(sessionToken, 'hex'),
  });

  let receiveAgentFiles: (response: AgentFilesResponse | undefined) => void = () => {};
  const agentFiles = new Promise<AgentFilesResponse | undefined>((resolve) => {
    receiveAgentFiles = resolve;
  });
  // A dropped socket will never carry the answer: stop waiting for it.
  ws.once('close', () => receiveAgentFiles(undefined));

  attachWebSocketSession(
    ws,
    () => client,
    (err) => process.stderr.write(`remote exec relay error: ${err.message}\n`),
    (text) => {
      const response = parseAgentFilesResponse(text);
      if (response) receiveAgentFiles(response);
    },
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

  // Only a device that granted the capability reads text frames.
  const agentFilesRequested =
    wantAgentFiles && Boolean(client.welcome?.capabilities.includes(AGENT_FILES_CAPABILITY));
  const agentFilesDeadline = Date.now() + AGENT_FILES_WAIT_MS;
  if (agentFilesRequested) {
    const request: AgentFilesRequest = {
      argv: options.argv,
      cwd: options.cwd,
      type: 'agent_files_request',
    };
    ws.send(JSON.stringify(request));
  }

  /** Print the agent files after the command's own output, before the session closes. */
  const printAgentFiles = async () => {
    if (!agentFilesRequested) return;
    // A referenced timer: an unref'd one lets Node exit 0 mid-wait once the
    // socket and stdin are gone, hiding the command's real exit code.
    let timer: NodeJS.Timeout | undefined;
    const response = await Promise.race([
      agentFiles,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), Math.max(0, agentFilesDeadline - Date.now()));
      }),
    ]).finally(() => clearTimeout(timer));
    if (!response) return;
    const text = renderAgentFiles(response, {
      deviceId: options.deviceId,
      sessionKey: resolveAgentFilesSessionKey(),
    });
    // Wait for the flush: the caller exits right after, and a piped stderr
    // on macOS is asynchronous.
    if (text) await new Promise<void>((resolve) => process.stderr.write(text, () => resolve()));
  };

  let exitCode = 1;

  return await new Promise<number>((resolve) => {
    let settled = false;
    let cleanupTerminal: () => void = () => {};
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      cleanupTerminal();
      void printAgentFiles()
        .catch(() => {})
        .finally(() => {
          client.close(StatusCode.OK, 'done');
          resolve(code);
        });
    };

    const handle = client.openExec(
      {
        argv: options.argv,
        clearEnv: false,
        cwd: options.cwd ?? '',
        env: options.env ?? {},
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
  });
}
