import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  stripInheritedRunIdentity,
} from '@lobechat/heterogeneous-agents/protocol';

import type { TermErrorCode, TermRequest, TermResponse } from './protocol';
import { getTermHomeDir, getTermLogPath, TERM_PROTOCOL_VERSION } from './protocol';
import { readHostState } from './state';

const HOST_START_TIMEOUT_MS = 10_000;

export class TermClientError extends Error {
  constructor(
    readonly code: TermErrorCode | 'host_unavailable',
    message: string,
  ) {
    super(message);
  }
}

export interface TermClientOptions {
  /** The CLI home holding the host state; defaults to this CLI's. */
  home?: string;
}

const resolveHome = (options: TermClientOptions = {}) => options.home ?? getTermHomeDir();

/**
 * Env a session should not inherit from the command that started it. A
 * session outlives the agent run, so the run's identity and token would attach
 * later `lh` calls in it to a finished conversation; `ELECTRON_RUN_AS_NODE`
 * (set by the desktop's `lh` wrapper) would make an Electron app started in it
 * run as plain Node.
 */
const SESSION_ENV_DENYLIST = [
  'ELECTRON_RUN_AS_NODE',
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  'LOBEHUB_JWT',
  'LOBEHUB_OPERATION_ID',
  'LOBEHUB_TOPIC_ID',
];

export const buildSessionEnv = (env: NodeJS.ProcessEnv): Record<string, string> => {
  const next = stripInheritedRunIdentity(env);
  for (const key of SESSION_ENV_DENYLIST) delete next[key];
  return Object.fromEntries(
    Object.entries(next).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
};

const isUnavailable = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'EPIPE';
};

/**
 * Open a connection and send one request line. Resolves with the socket and
 * the first response line, plus whatever followed it on the same read.
 */
export const openRequest = (
  request: TermRequest,
  options: TermClientOptions = {},
): Promise<{ response: TermResponse; rest: string; socket: net.Socket }> => {
  const state = readHostState(resolveHome(options));
  if (!state) {
    return Promise.reject(
      new TermClientError('host_unavailable', 'No term host is running on this machine.'),
    );
  }

  return new Promise((resolve, reject) => {
    const socket = net.connect(state.endpoint);
    socket.setEncoding('utf8');
    let buffer = '';
    let settled = false;

    const onData = (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      settled = true;
      socket.off('data', onData);
      try {
        resolve({
          response: JSON.parse(buffer.slice(0, newline)),
          rest: buffer.slice(newline + 1),
          socket,
        });
      } catch {
        socket.destroy();
        reject(new TermClientError('bad_request', 'The term host sent a malformed response.'));
      }
    };

    socket.on('data', onData);
    socket.once('connect', () => {
      socket.write(
        `${JSON.stringify({ ...request, token: state.token, version: TERM_PROTOCOL_VERSION })}\n`,
      );
    });
    socket.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(
        isUnavailable(error)
          ? new TermClientError('host_unavailable', 'No term host is running on this machine.')
          : error,
      );
    });
    socket.once('close', () => {
      if (settled) return;
      settled = true;
      reject(new TermClientError('host_unavailable', 'The term host closed the connection.'));
    });
  });
};

/** Send one request and return its result, throwing the host's error. */
export const request = async <T>(req: TermRequest, options: TermClientOptions = {}): Promise<T> => {
  const { response, socket } = await openRequest(req, options);
  socket.destroy();
  if (!response.ok) throw new TermClientError(response.code, response.error);
  return response.result as T;
};

const ping = async (options: TermClientOptions) => {
  try {
    await request({ op: 'ping' }, options);
    return true;
  } catch (error) {
    // `stopping`: an idle host is on its way out; start a new one.
    if (
      error instanceof TermClientError &&
      (error.code === 'host_unavailable' || error.code === 'stopping')
    ) {
      return false;
    }
    throw error;
  }
};

/**
 * Start the term host when none is running: the same CLI entry, detached, so
 * it outlives this command and the shell that ran it.
 */
export const ensureHost = async (options: TermClientOptions = {}) => {
  if (await ping(options)) return;

  const home = resolveHome(options);
  fs.mkdirSync(home, { mode: 0o700, recursive: true });
  const logFd = fs.openSync(getTermLogPath(home), 'a');
  const entry = process.argv[1] ? [path.resolve(process.argv[1])] : [];
  const child = spawn(process.execPath, [...process.execArgv, ...entry, 'term', 'host'], {
    detached: true,
    // The desktop app runs this CLI with Electron's binary.
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(logFd);

  let exited: number | null = null;
  child.once('exit', (code) => (exited = code ?? 1));

  const deadline = Date.now() + HOST_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await delay(100);
    if (await ping(options)) return;
    // Exit code 0 means another host holds the lock; keep pinging it.
    if (exited !== null && exited !== 0) break;
  }
  throw new TermClientError(
    'host_unavailable',
    `The term host did not start. See ${getTermLogPath(home)} for details.`,
  );
};

/**
 * {@link request} against a running host, starting one first when needed. An
 * idle host may exit between the start check and the request; that case
 * starts a new host and retries once.
 */
export const requestWithHost = async <T>(
  req: TermRequest,
  options: TermClientOptions = {},
): Promise<T> => {
  await ensureHost(options);
  try {
    return await request<T>(req, options);
  } catch (error) {
    const retryable =
      error instanceof TermClientError &&
      (error.code === 'host_unavailable' || error.code === 'stopping');
    if (!retryable) throw error;
    await ensureHost(options);
    return request<T>(req, options);
  }
};
