import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { attachSession, DETACH_KEY, TERMINAL_RESTORE_SEQUENCE } from './attach';
import { buildSessionEnv, openRequest, request, TermClientError } from './client';
import type { SpawnPty } from './host';
import { MAX_SESSIONS, TermHost } from './host';
import type { TermReadResult, TermSessionInfo, TermWaitResult } from './protocol';
import { TERM_PROTOCOL_VERSION } from './protocol';
import type { PtyProcess } from './session';
import { getTermLockPath, readHostState, writeHostState } from './state';

/** A PTY stand-in: records input, emits output and exit on demand. */
class FakePty extends EventEmitter implements PtyProcess {
  static nextPid = 1000;
  readonly pid = FakePty.nextPid++;
  input = '';
  killed?: string;
  size = { cols: 0, rows: 0 };
  /** Echo every input back, as a terminal in cooked mode would. */
  echo = false;

  constructor(
    readonly file: string,
    readonly args: string[],
    readonly options: { cols: number; cwd: string; env: Record<string, string>; rows: number },
  ) {
    super();
    this.size = { cols: options.cols, rows: options.rows };
  }

  onData = (listener: (data: string) => void) => this.on('data', listener);
  onExit = (listener: (event: { exitCode: number; signal?: number }) => void) =>
    this.on('exit', listener);
  write = (data: string) => {
    this.input += data;
    // A terminal in cooked mode echoes Enter as CR LF.
    if (this.echo) this.output(data.replaceAll('\r', '\r\n'));
  };
  resize = (cols: number, rows: number) => {
    this.size = { cols, rows };
  };
  kill = (signal?: string) => {
    this.killed = signal ?? 'SIGHUP';
    this.exit(129);
  };
  output(data: string) {
    this.emit('data', data);
  }
  exit(exitCode: number) {
    this.emit('exit', { exitCode });
  }
}

const describeUnix = process.platform === 'win32' ? describe.skip : describe;

describeUnix('TermHost', () => {
  let dir: string;
  let host: TermHost;
  let ptys: FakePty[];
  let onIdle: ReturnType<typeof vi.fn>;
  let client: { home: string };

  const spawnPty: SpawnPty = (file, args, options) => {
    const pty = new FakePty(file, args, options);
    ptys.push(pty);
    return pty;
  };

  const startHost = async (overrides: Partial<ConstructorParameters<typeof TermHost>[0]> = {}) => {
    host = new TermHost({
      home: client.home,
      onIdle,
      spawnPty,
      version: 'test',
      ...overrides,
    });
    expect(await host.start()).toBe(true);
  };

  const newSession = (name?: string, command?: string) =>
    request<TermSessionInfo>(
      { command, cwd: dir, env: { SHELL: '/bin/zsh' }, name, op: 'new' },
      client,
    );

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-term-'));
    client = { home: dir };
    ptys = [];
    onIdle = vi.fn();
    await startHost();
  });

  afterEach(async () => {
    await host.stop();
    fs.rmSync(dir, { force: true, recursive: true });
  });

  it('starts a command through the shell with the caller cwd and env', async () => {
    const session = await newSession('dev', 'npm run dev');

    expect(session).toMatchObject({ command: 'npm run dev', name: 'dev', status: 'running' });
    expect(ptys[0].file).toBe('/bin/zsh');
    expect(ptys[0].args).toEqual(['-c', 'npm run dev']);
    expect(ptys[0].options.cwd).toBe(dir);
    expect(ptys[0].options.env).toMatchObject({
      LOBEHUB_TERM_SESSION: 'dev',
      TERM: 'xterm-256color',
    });
  });

  it('names sessions automatically and refuses a duplicate running name', async () => {
    expect((await newSession()).name).toBe('t1');
    expect((await newSession()).name).toBe('t2');
    await expect(newSession('t1')).rejects.toMatchObject({ code: 'exists' });
    await expect(newSession('bad name')).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('sends text, named keys and Enter as one write', async () => {
    await newSession('s');
    await request({ enter: true, keys: ['C-c', 'Up'], name: 's', op: 'send', text: 'ls' }, client);
    expect(ptys[0].input).toBe('ls\u0003\u001B[A\r');

    await expect(request({ keys: ['Nope'], name: 's', op: 'send' }, client)).rejects.toMatchObject({
      code: 'bad_request',
    });
  });

  it('reads the rendered screen, the tail and plain output since a cursor', async () => {
    await newSession('s');
    ptys[0].output('\u001B[31mred\u001B[0m line\r\nsecond\r\n');
    const screen = await request<TermReadResult>({ mode: 'screen', name: 's', op: 'read' }, client);
    expect(screen.output).toBe('red line\nsecond');

    const tail = await request<TermReadResult>(
      { lines: 1, mode: 'tail', name: 's', op: 'read' },
      client,
    );
    expect(tail.output).toBe('second');

    const cursor = screen.cursor;
    ptys[0].output('third\r\n');
    const since = await request<TermReadResult>(
      { cursor, mode: 'since', name: 's', op: 'read' },
      client,
    );
    expect(since).toMatchObject({ output: 'third\n', truncated: false });
  });

  it('waits for a pattern in output produced after the last input', async () => {
    await newSession('s');
    ptys[0].echo = true;
    ptys[0].output('ready\r\n');
    await request({ enter: true, name: 's', op: 'send', text: 'build' }, client);

    // "ready" was printed before the send, so it must not satisfy the wait.
    const waiting = request<TermWaitResult>(
      { name: 's', op: 'wait', pattern: '^ready', timeoutMs: 5000 },
      client,
    );
    setTimeout(() => ptys[0].output('building…\r\nready\r\n'), 20);
    const result = await waiting;
    expect(result.reason).toBe('match');
    expect(result.output).toBe('building…\nready\n');
  });

  it('reports exit, idle and timeout', async () => {
    await newSession('s');
    const exitWait = request<TermWaitResult>(
      { exit: true, name: 's', op: 'wait', timeoutMs: 5000 },
      client,
    );
    setTimeout(() => ptys[0].exit(3), 20);
    expect(await exitWait).toMatchObject({ exitCode: 3, reason: 'exit', status: 'exited' });

    await newSession('q');
    const idle = await request<TermWaitResult>(
      { idleMs: 30, name: 'q', op: 'wait', timeoutMs: 5000 },
      client,
    );
    expect(idle.reason).toBe('idle');

    const timeout = await request<TermWaitResult>(
      { name: 'q', op: 'wait', pattern: 'never', timeoutMs: 30 },
      client,
    );
    expect(timeout.reason).toBe('timeout');
  });

  it('ends a wait and an attached client when the session is killed', async () => {
    await newSession('s');
    const waiting = request<TermWaitResult>(
      { exit: true, name: 's', op: 'wait', timeoutMs: 5000 },
      client,
    );
    const { rest, socket } = await openRequest({ name: 's', op: 'attach' }, client);
    let received = rest;
    socket.on('data', (chunk: string) => (received += chunk));
    const closed = new Promise((resolve) => socket.once('close', resolve));

    await request({ name: 's', op: 'kill' }, client);
    expect((await waiting).reason).toBe('killed');
    await closed;
    expect(received).toContain('"t":"x"');
  });

  it('escalates to SIGKILL when the program ignores SIGHUP', async () => {
    await newSession('s');
    const pty = ptys[0];
    const signals: string[] = [];
    pty.kill = (signal?: string) => {
      signals.push(signal ?? 'SIGHUP');
      if (signal === 'SIGKILL') pty.exit(137);
    };
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await request({ name: 's', op: 'kill' }, client);
      expect(signals).toEqual(['SIGHUP']);
      await vi.advanceTimersByTimeAsync(2500);
      expect(signals).toEqual(['SIGHUP', 'SIGKILL']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not count a send whose answer has not arrived as idle', async () => {
    await newSession('s');
    ptys[0].output('Password: ');
    await new Promise((resolve) => setTimeout(resolve, 60));
    // No echo for a password; the last output is older than the idle window.
    await request({ enter: true, name: 's', op: 'send', text: 'secret' }, client);
    const waiting = request<TermWaitResult>(
      { idleMs: 50, name: 's', op: 'wait', timeoutMs: 5000 },
      client,
    );
    setTimeout(() => ptys[0].output('\r\nWelcome\r\n'), 20);
    const result = await waiting;
    expect(result.reason).toBe('idle');
    expect(result.output).toContain('Welcome');
  });

  it('does not match the echo of the line just typed', async () => {
    await newSession('s');
    ptys[0].echo = true;
    await request({ enter: true, name: 's', op: 'send', text: 'make test' }, client);
    const waiting = request<TermWaitResult>(
      { name: 's', op: 'wait', pattern: 'test', timeoutMs: 5000 },
      client,
    );
    setTimeout(() => ptys[0].output('ran 3 tests\r\n'), 30);
    const result = await waiting;
    expect(result.reason).toBe('match');
    expect(result.output).toBe('ran 3 tests\n');
  });

  it('does not skip the first answer line when the program turned echo off', async () => {
    await newSession('s');
    // `stty -echo; read answer; printf 'READY\n'`: nothing echoes the answer.
    await request({ enter: true, name: 's', op: 'send', text: 'my answer' }, client);
    const waiting = request<TermWaitResult>(
      { name: 's', op: 'wait', pattern: '^READY', timeoutMs: 5000 },
      client,
    );
    setTimeout(() => ptys[0].output('READY\r\n'), 20);
    const result = await waiting;
    expect(result.reason).toBe('match');
    expect(result.output).toBe('READY\n');
  });

  it('stops expecting an echo that never comes', async () => {
    await newSession('s');
    await request({ enter: true, name: 's', op: 'send', text: 'secret' }, client);
    // Output without any newline long after the input: still searchable.
    const waiting = request<TermWaitResult>(
      { name: 's', op: 'wait', pattern: 'Continue\\?', timeoutMs: 5000 },
      client,
    );
    setTimeout(() => ptys[0].output('Continue? '), 600);
    expect((await waiting).reason).toBe('match');
  });

  it('answers terminal queries for an unattended program, not for an attached one', async () => {
    await newSession('s');
    // A raw-mode program asking for the cursor position stalls without a reply.
    ptys[0].output('\u001B[6n');
    await request({ mode: 'screen', name: 's', op: 'read' }, client);
    expect(ptys[0].input).toMatch(new RegExp(String.raw`^\u001B\[\d+;\d+R$`));

    ptys[0].input = '';
    const { socket } = await openRequest({ name: 's', op: 'attach' }, client);
    await vi.waitFor(async () => {
      const { sessions } = await request<{ sessions: TermSessionInfo[] }>({ op: 'list' }, client);
      expect(sessions[0].attached).toBe(1);
    });
    ptys[0].output('\u001B[6n');
    await request({ mode: 'screen', name: 's', op: 'read' }, client);
    // The attached person's terminal answers; the host must not answer twice.
    expect(ptys[0].input).toBe('');
    socket.destroy();
  });

  it('restores the caller terminal display modes on detach', async () => {
    await newSession('s');
    // A TUI switched to the alternate screen and hid the cursor.
    ptys[0].output('\u001B[?1049h\u001B[?25l');

    const stdin = Object.assign(new EventEmitter(), {
      isTTY: true,
      pause: vi.fn(),
      resume: vi.fn(),
      setRawMode: vi.fn(),
    });
    let written = '';
    const stdout = Object.assign(new EventEmitter(), {
      columns: 80,
      isTTY: true,
      rows: 24,
      write: (chunk: string) => ((written += chunk), true),
    });
    const stderr = { write: () => true };

    const done = attachSession('s', client, {
      stderr: stderr as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stdout as unknown as NodeJS.WriteStream,
    });
    await vi.waitFor(() => expect(stdin.setRawMode).toHaveBeenCalledWith(true));
    stdin.emit('data', Buffer.from(DETACH_KEY));

    expect(await done).toBe(0);
    expect(written.endsWith(TERMINAL_RESTORE_SEQUENCE)).toBe(true);
    // The session keeps running.
    const { sessions } = await request<{ sessions: TermSessionInfo[] }>({ op: 'list' }, client);
    expect(sessions[0].status).toBe('running');
  });

  it('keeps a new session that reuses the name of a killed one', async () => {
    await host.stop();
    await startHost({ retentionMs: 20 });
    await newSession('s');
    ptys[0].exit(0);
    await newSession('s');
    await new Promise((resolve) => setTimeout(resolve, 60));
    const { sessions } = await request<{ sessions: TermSessionInfo[] }>({ op: 'list' }, client);
    expect(sessions.map((x) => x.name)).toEqual(['s']);
    expect(sessions[0].status).toBe('running');
  });

  it('refuses input to an exited session but keeps it readable', async () => {
    await newSession('s');
    ptys[0].output('bye\r\n');
    ptys[0].exit(0);
    await expect(request({ name: 's', op: 'send', text: 'x' }, client)).rejects.toMatchObject({
      code: 'not_running',
    });
    const read = await request<TermReadResult>({ mode: 'screen', name: 's', op: 'read' }, client);
    expect(read).toMatchObject({ exitCode: 0, output: 'bye', status: 'exited' });
  });

  it('caps open sessions, making room by dropping the oldest exited one', async () => {
    for (let i = 0; i < MAX_SESSIONS; i++) await newSession(`s${i}`);
    await expect(newSession('extra')).rejects.toMatchObject({ code: 'limit' });

    ptys[0].exit(0);
    await newSession('extra');
    const { sessions } = await request<{ sessions: TermSessionInfo[] }>({ op: 'list' }, client);
    expect(sessions.map((s) => s.name)).not.toContain('s0');
    expect(sessions).toHaveLength(MAX_SESSIONS);
  });

  it('kills a session and its process', async () => {
    await newSession('s');
    const result = await request<{ killed: string[] }>({ name: 's', op: 'kill' }, client);
    expect(result.killed).toEqual(['s']);
    expect(ptys[0].killed).toBe('SIGHUP');
    await expect(request({ mode: 'screen', name: 's', op: 'read' }, client)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('rejects a wrong token and a different protocol version', async () => {
    const state = readHostState(dir)!;
    writeHostState(dir, { ...state, token: 'x'.repeat(64) });
    await expect(request({ op: 'list' }, client)).rejects.toMatchObject({ code: 'unauthorized' });
    writeHostState(dir, state);

    // Simulate a client from a CLI with another protocol version.
    const net = await import('node:net');
    const reply = await new Promise<string>((resolve) => {
      const s = net.connect(state.endpoint, () =>
        s.write(
          `${JSON.stringify({ op: 'list', token: state.token, version: TERM_PROTOCOL_VERSION + 1 })}\n`,
        ),
      );
      s.setEncoding('utf8');
      s.on('data', (d: string) => resolve(d));
    });
    expect(JSON.parse(reply)).toMatchObject({ code: 'version_mismatch', ok: false });
  });

  it('listens on an unguessable endpoint recorded in a private state file', async () => {
    const state = readHostState(dir)!;
    expect(state.endpoint).toMatch(/term-[\da-f]{16}\.sock$/);
    expect(state.token).toHaveLength(64);
    expect(fs.statSync(path.join(dir, 'term.json')).mode & 0o077).toBe(0);
    expect(fs.statSync(state.endpoint).mode & 0o077).toBe(0);

    await host.stop();
    await startHost();
    expect(readHostState(dir)!.endpoint).not.toBe(state.endpoint);
  });

  it('streams a snapshot then live output to an attached client and forwards its input', async () => {
    await newSession('s');
    ptys[0].echo = true;
    ptys[0].output('hello\r\n');

    const { response, rest, socket } = await openRequest(
      { cols: 80, name: 's', op: 'attach', rows: 20 },
      client,
    );
    expect(response.ok).toBe(true);
    expect(ptys[0].size).toEqual({ cols: 80, rows: 20 });

    let received = rest;
    socket.on('data', (chunk: string) => (received += chunk));
    socket.write(`${JSON.stringify({ d: 'typed', t: 'i' })}\n`);
    await vi.waitFor(() => expect(ptys[0].input).toBe('typed'));
    await vi.waitFor(() => expect(received).toContain('"d":"typed"'));

    const frames = received
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    // The first frame redraws what was already on screen.
    expect(frames[0].t).toBe('o');
    expect(frames[0].d).toContain('hello');

    const list = await request<{ sessions: TermSessionInfo[] }>({ op: 'list' }, client);
    expect(list.sessions[0].attached).toBe(1);

    ptys[0].exit(0);
    await vi.waitFor(() => expect(received).toContain('"t":"x"'));
    socket.destroy();
  });

  it('steps aside while another live host holds the lock', async () => {
    const second = new TermHost({ home: dir, spawnPty, version: 'second' });
    expect(await second.start()).toBe(false);
    // The first host still answers, and the state still points at it.
    await expect(request({ op: 'ping' }, client)).resolves.toMatchObject({ version: 'test' });
  });

  it('takes over from a host that died without cleaning up', async () => {
    const dead = readHostState(dir)!;
    // Simulate a crash: the lock names a pid that no longer runs, and the
    // state and socket file are left behind.
    await host.stop();
    fs.writeFileSync(getTermLockPath(dir), '999999999');
    writeHostState(dir, dead);
    fs.writeFileSync(dead.endpoint, '');

    await startHost();
    await expect(request({ op: 'ping' }, client)).resolves.toBeTruthy();
    expect(fs.existsSync(dead.endpoint)).toBe(false);
  });

  it('reports a missing host as unavailable', async () => {
    await host.stop();
    const error = await request({ op: 'list' }, client).catch((e) => e);
    expect(error).toBeInstanceOf(TermClientError);
    expect(error.code).toBe('host_unavailable');
  });

  it('goes idle once it has no sessions and no connections', async () => {
    await host.stop();
    await startHost({ idleExitMs: 20 });
    await newSession('s');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onIdle).not.toHaveBeenCalled();

    await request({ name: 's', op: 'kill' }, client);
    await vi.waitFor(() => expect(onIdle).toHaveBeenCalled());
  });
});

describe('buildSessionEnv', () => {
  it('drops the agent run identity and the desktop wrapper flag', () => {
    const env = buildSessionEnv({
      ELECTRON_RUN_AS_NODE: '1',
      HOME: '/home/u',
      LOBEHUB_AGENT_ID: 'agt',
      LOBEHUB_DEVICE_ID: 'dev',
      LOBEHUB_JWT: 'jwt',
      LOBEHUB_JWT_FILE: '/tmp/jwt',
      LOBEHUB_MODEL: 'model',
      LOBEHUB_OPERATION_ID: 'op',
      LOBEHUB_PROVIDER: 'provider',
      LOBEHUB_TOPIC_ID: 'tpc',
      PATH: '/usr/bin',
      UNSET: undefined,
    });
    expect(env).toEqual({ HOME: '/home/u', PATH: '/usr/bin' });
  });
});
