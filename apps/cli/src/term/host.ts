import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';

import { request as requestHost } from './client';
import type {
  AttachFrame,
  TermErrorCode,
  TermHostInfo,
  TermNewArgs,
  TermReadArgs,
  TermReadResult,
  TermRequest,
  TermRequestEnvelope,
  TermResponse,
  TermSendArgs,
  TermWaitArgs,
  TermWaitResult,
} from './protocol';
import { SESSION_NAME_PATTERN, TERM_PROTOCOL_VERSION } from './protocol';
import type { PtyProcess } from './session';
import { TermSession } from './session';
import {
  acquireHostLock,
  createEndpoint,
  readHostState,
  releaseHostLock,
  removeHostState,
  writeHostState,
} from './state';
import { keyToSequence, resolveShellLaunch } from './text';

export const MAX_SESSIONS = 16;
/** How long an exited session stays readable before it is removed. */
export const EXITED_RETENTION_MS = 10 * 60_000;
/** The host exits after this long with no sessions and no connections. */
export const HOST_IDLE_EXIT_MS = 60_000;
export const MAX_WAIT_MS = 10 * 60_000;
const WAIT_OUTPUT_LIMIT = 16 * 1024;
/** `wait --for` searches at most this much recent output per chunk, to keep chatty programs cheap. */
const WAIT_SEARCH_WINDOW = 64 * 1024;
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

export type SpawnPty = (
  file: string,
  args: string[],
  options: { cols: number; cwd: string; env: Record<string, string>; name: string; rows: number },
) => PtyProcess;

export interface TermHostOptions {
  /** The CLI home: holds the state and lock files, and usually the socket. */
  home: string;
  idleExitMs?: number;
  /** Called once the host has nothing left to serve; the CLI exits the process. */
  onIdle?: () => void;
  platform?: NodeJS.Platform;
  retentionMs?: number;
  spawnPty: SpawnPty;
  version: string;
}

class TermError extends Error {
  constructor(
    readonly code: TermErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The process that owns every terminal session on this machine (per CLI home).
 *
 * `lh term new` starts it on demand, detached from the caller; it exits on its
 * own once it has had no sessions and no connections for a minute. It is not
 * part of `lh connect`, so upgrading or restarting the connection never ends a
 * session.
 */
export class TermHost {
  readonly sessions = new Map<string, TermSession>();
  private server?: net.Server;
  private endpoint = '';
  private token = '';
  private stopping = false;
  private readonly sockets = new Set<net.Socket>();
  private idleTimer?: NodeJS.Timeout;
  private readonly cleanupTimers = new Map<string, NodeJS.Timeout>();
  private readonly startedAt = new Date();
  private nextId = 1;

  constructor(private readonly options: TermHostOptions) {}

  private get platform() {
    return this.options.platform ?? process.platform;
  }

  /**
   * Take the single-host lock and listen on a fresh endpoint. Resolves `false`
   * when another live host holds the lock, so a racing second start steps aside.
   */
  async start(): Promise<boolean> {
    const { home } = this.options;
    fs.mkdirSync(home, { mode: 0o700, recursive: true });
    const reachable = () =>
      requestHost({ op: 'ping' }, { home }).then(
        () => true,
        () => false,
      );
    if (!(await acquireHostLock(home, reachable))) return false;

    try {
      const previous = readHostState(home);
      const endpoint = createEndpoint(home, this.platform);
      const server = net.createServer((socket) => this.handleConnection(socket));
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(endpoint, () => {
          server.off('error', reject);
          resolve();
        });
      });
      if (this.platform !== 'win32') fs.chmodSync(endpoint, 0o600);

      this.endpoint = endpoint;
      this.token = randomBytes(32).toString('hex');
      this.server = server;
      writeHostState(home, {
        endpoint,
        pid: process.pid,
        token: this.token,
        version: this.options.version,
      });
      // The socket file of a host that died without cleaning up.
      if (previous && this.platform !== 'win32' && previous.endpoint !== endpoint) {
        fs.rmSync(previous.endpoint, { force: true });
      }
    } catch (error) {
      releaseHostLock(home);
      throw error;
    }

    this.scheduleIdleCheck();
    return true;
  }

  /** End every session, close every connection and give up the endpoint. */
  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    clearTimeout(this.idleTimer);
    const { home } = this.options;
    // Let a new host start right away instead of waiting for this one to finish.
    if (this.token) removeHostState(home, this.token);
    releaseHostLock(home);

    await Promise.all([...this.sessions.keys()].map((name) => this.remove(name)));
    for (const socket of this.sockets) socket.destroy();
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (this.platform !== 'win32' && this.endpoint) fs.rmSync(this.endpoint, { force: true });
  }

  info(): TermHostInfo {
    return {
      pid: process.pid,
      startedAt: this.startedAt.toISOString(),
      version: this.options.version,
    };
  }

  // ── connections ───────────────────────────────────────

  private handleConnection(socket: net.Socket) {
    this.sockets.add(socket);
    clearTimeout(this.idleTimer);
    socket.setEncoding('utf8');
    let pending = '';
    let handled = false;

    socket.on('close', () => {
      this.sockets.delete(socket);
      this.scheduleIdleCheck();
    });
    socket.on('error', () => socket.destroy());

    socket.on('data', (chunk: string) => {
      if (handled) return;
      pending += chunk;
      if (pending.length > MAX_REQUEST_BYTES) return void socket.destroy();
      const newline = pending.indexOf('\n');
      if (newline === -1) return;
      handled = true;
      const line = pending.slice(0, newline);
      const rest = pending.slice(newline + 1);
      void this.handleRequestLine(socket, line, rest);
    });
  }

  private async handleRequestLine(socket: net.Socket, line: string, rest: string) {
    const reply = (response: TermResponse) => {
      if (!socket.destroyed) socket.end(`${JSON.stringify(response)}\n`);
    };

    let request: TermRequestEnvelope;
    try {
      request = JSON.parse(line);
    } catch {
      return reply({ code: 'bad_request', error: 'Malformed request.', ok: false });
    }

    if (!this.checkToken(request.token)) {
      return reply({ code: 'unauthorized', error: 'Invalid term host token.', ok: false });
    }
    if (this.stopping) {
      return reply({ code: 'stopping', error: 'The term host is shutting down.', ok: false });
    }
    if (request.version !== TERM_PROTOCOL_VERSION) {
      return reply({
        code: 'version_mismatch',
        error: `The running term host (lh ${this.options.version}) speaks protocol ${TERM_PROTOCOL_VERSION}, this lh speaks ${request.version}.`,
        ok: false,
      });
    }

    try {
      if (request.op === 'attach') return await this.attach(socket, request, rest);
      const result = await this.dispatch(request);
      reply({ ok: true, result });
    } catch (error) {
      if (error instanceof TermError) {
        return reply({ code: error.code, error: error.message, ok: false });
      }
      reply({ code: 'bad_request', error: (error as Error).message, ok: false });
    }
  }

  private checkToken(token: unknown) {
    if (typeof token !== 'string' || token.length !== this.token.length) return false;
    return timingSafeEqual(Buffer.from(token), Buffer.from(this.token));
  }

  private dispatch(request: TermRequest): Promise<unknown> | unknown {
    switch (request.op) {
      case 'ping': {
        return this.info();
      }
      case 'list': {
        return { host: this.info(), sessions: [...this.sessions.values()].map((s) => s.info()) };
      }
      case 'new': {
        return this.create(request);
      }
      case 'send': {
        return this.send(request);
      }
      case 'read': {
        return this.read(request);
      }
      case 'wait': {
        return this.wait(request);
      }
      case 'kill': {
        return this.kill(request);
      }
      default: {
        throw new TermError('bad_request', `Unknown operation.`);
      }
    }
  }

  // ── operations ────────────────────────────────────────

  private getSession(name: string | undefined) {
    const session = name ? this.sessions.get(name) : undefined;
    if (!session) throw new TermError('not_found', `No terminal session named "${name}".`);
    return session;
  }

  private create(args: TermNewArgs) {
    const name = args.name ?? this.nextName();
    if (!SESSION_NAME_PATTERN.test(name)) {
      throw new TermError(
        'bad_request',
        'A session name is 1-64 letters, digits, "_", "." or "-", starting with a letter, digit or "_".',
      );
    }
    const existing = this.sessions.get(name);
    if (existing?.status === 'running') {
      throw new TermError('exists', `A session named "${name}" is already running.`);
    }
    if (existing) void this.remove(name);

    if (this.sessions.size >= MAX_SESSIONS) this.evictOldestExited();
    if (this.sessions.size >= MAX_SESSIONS) {
      throw new TermError(
        'limit',
        `At most ${MAX_SESSIONS} sessions can be open; kill one with \`lh term kill <name>\`.`,
      );
    }

    const cols = clampSize(args.cols, 120);
    const rows = clampSize(args.rows, 32);
    const env: Record<string, string> = {
      ...args.env,
      COLORTERM: 'truecolor',
      LOBEHUB_TERM_SESSION: name,
      TERM: 'xterm-256color',
    };
    const launch = resolveShellLaunch(args.command, env, this.platform);

    let pty: PtyProcess;
    try {
      pty = this.options.spawnPty(launch.file, launch.args, {
        cols,
        cwd: args.cwd,
        env,
        name: 'xterm-256color',
        rows,
      });
    } catch (error) {
      throw new TermError(
        'spawn_failed',
        `Could not start the session: ${(error as Error).message}`,
      );
    }

    const session = new TermSession({
      cols,
      command: args.command ?? launch.file,
      cwd: args.cwd,
      name,
      pty,
      rows,
    });
    session.once('exit', () => {
      // Already killed, and the name may belong to a newer session by now.
      if (this.sessions.get(name) !== session) return;
      const timer = setTimeout(() => {
        if (this.sessions.get(name) === session) void this.remove(name);
      }, this.options.retentionMs ?? EXITED_RETENTION_MS);
      timer.unref();
      this.cleanupTimers.set(name, timer);
    });
    this.sessions.set(name, session);
    return session.info();
  }

  private nextName() {
    while (this.sessions.has(`t${this.nextId}`)) this.nextId++;
    return `t${this.nextId++}`;
  }

  private evictOldestExited() {
    const exited = [...this.sessions.values()]
      .filter((s) => s.status === 'exited')
      .sort((a, b) => (a.exitedAt?.getTime() ?? 0) - (b.exitedAt?.getTime() ?? 0));
    if (exited[0]) void this.remove(exited[0].name);
  }

  /**
   * Drop a session: waits and attached clients on it end first (`removed`),
   * then the program gets SIGHUP and, if it ignores that, SIGKILL.
   */
  private async remove(name: string) {
    const session = this.sessions.get(name);
    if (!session) return;
    clearTimeout(this.cleanupTimers.get(name));
    this.cleanupTimers.delete(name);
    this.sessions.delete(name);
    session.emit('removed');
    this.scheduleIdleCheck();
    await session.terminate();
    session.dispose();
  }

  private send(args: TermSendArgs) {
    const session = this.getSession(args.name);
    let data = args.text ?? '';
    try {
      for (const key of args.keys ?? []) data += keyToSequence(key);
    } catch (error) {
      throw new TermError('bad_request', (error as Error).message);
    }
    if (args.enter) data += '\r';
    if (!data) throw new TermError('bad_request', 'Nothing to send: give text, --keys or --enter.');
    if (!session.write(data)) {
      throw new TermError('not_running', `Session "${args.name}" has exited.`);
    }
    return { cursor: session.lastInputCursor, name: session.name };
  }

  private async read(args: TermReadArgs): Promise<TermReadResult> {
    const session = this.getSession(args.name);
    const base = { cursor: session.cursor, exitCode: session.exitCode, status: session.status };
    switch (args.mode) {
      case 'screen': {
        return { ...base, output: await session.screen() };
      }
      case 'tail': {
        return { ...base, output: await session.tail(clampLines(args.lines)) };
      }
      case 'since': {
        const { output, truncated } = session.since(args.cursor ?? 0);
        return {
          ...base,
          output: args.raw ? output : session.plainSince(args.cursor ?? 0),
          truncated,
        };
      }
      default: {
        throw new TermError('bad_request', 'Unknown read mode.');
      }
    }
  }

  private wait(args: TermWaitArgs): Promise<TermWaitResult> {
    const session = this.getSession(args.name);
    let pattern: RegExp | undefined;
    if (args.pattern !== undefined) {
      try {
        pattern = new RegExp(args.pattern, 'm');
      } catch (error) {
        throw new TermError('bad_request', `Invalid pattern: ${(error as Error).message}`);
      }
    }
    if (!pattern && !args.exit && !args.idleMs) {
      throw new TermError(
        'bad_request',
        'Say what to wait for: --for <regex>, --exit or --idle <ms>.',
      );
    }
    // Read at each check: `waitStart` moves past the echo of the typed line.
    const from = () => args.since ?? session.waitStart;
    const timeoutMs = Math.min(Math.max(args.timeoutMs, 0), MAX_WAIT_MS);

    return new Promise<TermWaitResult>((resolve) => {
      let idleTimer: NodeJS.Timeout | undefined;
      const finish = (reason: TermWaitResult['reason']) => {
        clearTimeout(timer);
        clearTimeout(idleTimer);
        clearTimeout(echoTimer);
        session.off('data', onData);
        session.off('exit', onExit);
        session.off('removed', onRemoved);
        const output = session.plainSince(from());
        resolve({
          cursor: session.cursor,
          exitCode: session.exitCode,
          output: output.length > WAIT_OUTPUT_LIMIT ? output.slice(-WAIT_OUTPUT_LIMIT) : output,
          reason,
          status: session.status,
        });
      };
      const armIdle = () => {
        if (!args.idleMs) return;
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => finish('idle'), args.idleMs);
      };
      let echoTimer: NodeJS.Timeout | undefined;
      const check = () => {
        const echoPending = args.since === undefined ? session.echoPendingFor : 0;
        if (echoPending > 0) {
          clearTimeout(echoTimer);
          echoTimer = setTimeout(check, echoPending);
          return false;
        }
        if (
          pattern?.test(session.plainSince(Math.max(from(), session.cursor - WAIT_SEARCH_WINDOW)))
        ) {
          finish('match');
          return true;
        }
        return false;
      };
      const onData = () => {
        if (!check()) armIdle();
      };
      const onExit = () => {
        if (check()) return;
        finish('exit');
      };
      const onRemoved = () => finish('killed');

      const timer = setTimeout(() => finish('timeout'), timeoutMs);
      session.on('data', onData);
      session.on('exit', onExit);
      session.on('removed', onRemoved);
      if (check()) return;
      if (session.status === 'exited') return finish('exit');
      // Quiet counts from the last output or input, which may predate this
      // wait; input counts so a send whose answer is still coming is not idle.
      if (args.idleMs) {
        const quietFor = Date.now() - Math.max(session.lastOutputAt, session.lastInputAt);
        if (quietFor >= args.idleMs) return finish('idle');
        idleTimer = setTimeout(() => finish('idle'), args.idleMs - quietFor);
      }
    });
  }

  private kill(args: { all?: boolean; name?: string }) {
    const names = args.all ? [...this.sessions.keys()] : [this.getSession(args.name).name];
    for (const name of names) void this.remove(name);
    return { killed: names };
  }

  private async attach(
    socket: net.Socket,
    args: { cols?: number; name: string; rows?: number },
    rest: string,
  ) {
    const session = this.getSession(args.name);
    if (args.cols && args.rows)
      session.resize(clampSize(args.cols, session.cols), clampSize(args.rows, session.rows));

    const send = (frame: AttachFrame) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(frame)}\n`);
    };

    // Listen for input before the first await, so a keystroke sent right after
    // the request is not lost while the snapshot is rendered.
    let pending = rest;
    const handleFrames = () => {
      let newline = pending.indexOf('\n');
      while (newline !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        try {
          const frame = JSON.parse(line) as AttachFrame;
          if (frame.t === 'i') session.write(frame.d);
          else if (frame.t === 'r')
            session.resize(
              clampSize(frame.cols, session.cols),
              clampSize(frame.rows, session.rows),
            );
        } catch {
          // Ignore a malformed frame rather than dropping the attached user.
        }
        newline = pending.indexOf('\n');
      }
      if (pending.length > MAX_REQUEST_BYTES) socket.destroy();
    };
    socket.on('data', (chunk: string) => {
      pending += chunk;
      handleFrames();
    });
    handleFrames();

    // Subscribe before the snapshot: output emitted after it was taken is
    // queued and sent after it, so the client sees every byte exactly once.
    let queued: string[] | undefined = [];
    const onData = (data: string) => (queued ? queued.push(data) : send({ d: data, t: 'o' }));
    const onExit = () => {
      if (queued) return;
      send({ code: session.exitCode, t: 'x' });
      socket.end();
    };
    // Killed while attached: tell the client it is over, whatever the process does next.
    const onRemoved = () => {
      send({ code: session.exitCode, t: 'x' });
      socket.end();
    };
    session.on('data', onData);
    session.once('removed', onRemoved);
    session.attached++;

    const snapshot = await session.snapshot();
    socket.write(
      `${JSON.stringify({ ok: true, result: session.info() } satisfies TermResponse)}\n`,
    );
    send({ d: snapshot, t: 'o' });
    for (const data of queued) send({ d: data, t: 'o' });
    queued = undefined;

    if (session.status === 'exited' || socket.destroyed) {
      session.off('data', onData);
      session.off('removed', onRemoved);
      session.attached = Math.max(0, session.attached - 1);
      send({ code: session.exitCode, t: 'x' });
      socket.end();
      return;
    }

    session.once('exit', onExit);
    socket.once('close', () => {
      session.attached = Math.max(0, session.attached - 1);
      session.off('data', onData);
      session.off('exit', onExit);
      session.off('removed', onRemoved);
    });
  }

  // ── idle exit ─────────────────────────────────────────

  private scheduleIdleCheck() {
    clearTimeout(this.idleTimer);
    if (!this.server || this.stopping || this.sockets.size > 0 || this.sessions.size > 0) return;
    this.idleTimer = setTimeout(() => {
      if (this.sockets.size === 0 && this.sessions.size === 0) this.options.onIdle?.();
    }, this.options.idleExitMs ?? HOST_IDLE_EXIT_MS);
    this.idleTimer.unref();
  }
}

const clampSize = (value: number | undefined, fallback: number) => {
  if (!value || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.floor(value), 2), 1000);
};

const clampLines = (value: number | undefined) => {
  if (!value || !Number.isFinite(value)) return 50;
  return Math.min(Math.max(Math.floor(value), 1), 5000);
};
