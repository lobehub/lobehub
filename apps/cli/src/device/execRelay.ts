import { timingSafeEqual } from 'node:crypto';
import os from 'node:os';

import {
  ClientSession,
  createRootResolver,
  type ExecStreamHandle,
  ExecutorServer,
  SessionClosed,
  StatusCode,
} from '@lobechat/device-executor';
import type { ExecSessionOpenMessage } from '@lobechat/device-gateway-client';
import WebSocket from 'ws';

import { cliVersion } from '../pkg';
import { loadPty } from '../utils/pty';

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

const ignoreClosed = (promise: Promise<void>) => {
  promise.catch((err) => {
    if (!(err instanceof SessionClosed)) {
      process.stderr.write(`remote exec input error: ${(err as Error).message}\n`);
    }
  });
};

const attachLocalTerminal = (handle: ExecStreamHandle, useTty: boolean): (() => void) => {
  const wasRaw = Boolean(process.stdin.isTTY && (process.stdin as NodeJS.ReadStream).isRaw);

  const onStdinData = (chunk: Buffer) => ignoreClosed(handle.sendStdin(chunk));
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
 */
export function handleExecSessionOpen(
  gatewayUrl: string,
  msg: ExecSessionOpenMessage,
  logger: ExecRelayServerLogger,
  roots: string[] = [os.homedir()],
) {
  const expectedToken = Buffer.from(msg.sessionToken, 'hex');
  const url = toWebSocketRelayUrl(gatewayUrl, msg.relayPath, 'device');

  const server = new ExecutorServer({
    checkToken: (token) =>
      token.length === expectedToken.length &&
      expectedToken.length > 0 &&
      timingSafeEqual(Buffer.from(token), expectedToken),
    exec: { loadPty: loadPty as never, termGraceMs: 2000 },
    fs: {
      resolveRoot: createRootResolver(roots),
      resumeMs: 30_000,
    },
    implementation: { name: '@lobehub/cli', version: cliVersion },
  });

  const ws = new WebSocket(url, {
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
  );
}

export interface RemoteDeviceExecOptions {
  argv: string[];
  cwd?: string;
  deviceId: string;
  env?: Record<string, string>;
  gatewayUrl: string;
  token: string;
  tty?: boolean;
  workspaceId?: string;
}

/**
 * Opens a relayed exec session to a connected device via `POST /api/exec/open`
 * and streams stdin/stdout/stderr (plus PTY resize & signals when `tty` is set)
 * until the remote command exits. Returns the remote exit code.
 */
export async function runRemoteDeviceExec(options: RemoteDeviceExecOptions): Promise<number> {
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
    sessionId: string;
    sessionToken: string;
  };

  const wsUrl = toWebSocketRelayUrl(options.gatewayUrl, relayPath, 'client');
  const ws = new WebSocket(wsUrl, {
    headers: { Authorization: `Bearer ${clientToken}` },
  });
  ws.binaryType = 'nodebuffer';

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });

  const useTty = options.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const client = new ClientSession({
    ...makeWebSocketTransport(ws),
    capabilities: ['exec', 'exec.pty', 'exec.pgroup', 'exec.signals.posix'],
    implementation: { name: '@lobehub/cli', version: cliVersion },
    token: Buffer.from(sessionToken, 'hex'),
  });

  attachWebSocketSession(
    ws,
    () => client,
    (err) => process.stderr.write(`remote exec relay error: ${err.message}\n`),
  );

  await client.connect();

  let exitCode = 1;

  return await new Promise<number>((resolve) => {
    let settled = false;
    let cleanupTerminal: () => void = () => {};
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      cleanupTerminal();
      client.close(StatusCode.OK, 'done');
      resolve(code);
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
              process.stdout.write(out.body.value);
              break;
            }
            case 'stderr': {
              process.stderr.write(out.body.value);
              break;
            }
            case 'exited': {
              if (out.body.value.status.case === 'code') {
                exitCode = out.body.value.status.value;
              } else if (out.body.value.status.case === 'signal') {
                exitCode = 128;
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
