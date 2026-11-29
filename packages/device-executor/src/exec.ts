import { type ChildProcess, spawn, type SpawnOptions, type StdioOptions } from 'node:child_process';
import { constants as fsConstants, promises as fsp } from 'node:fs';
import { constants as osConstants } from 'node:os';
import path from 'node:path';

import { create, type MessageInitShape } from '@bufbuild/protobuf';

import { type ExecInput, ExecOutputSchema, type ExecStart } from './generated/rbep/v1/exec_pb';
import { type Frame, StatusCode } from './generated/rbep/v1/session_pb';
import { Refusal, type StreamContext, type StreamHandler } from './session';

const IS_WINDOWS = process.platform === 'win32';

type OutputBody = MessageInitShape<typeof ExecOutputSchema>['body'];

/** The slice of a `node-pty` PTY this module drives. */
export interface Pty {
  kill: (signal?: string) => void;
  onData: (listener: (data: string) => void) => unknown;
  onExit: (listener: (event: { exitCode: number; signal?: number }) => void) => unknown;
  pause: () => void;
  pid: number;
  resize: (cols: number, rows: number) => void;
  resume: () => void;
  write: (data: string | Buffer) => void;
}

export interface PtyModule {
  spawn: (
    file: string,
    args: string[],
    options: {
      cols: number;
      cwd: string;
      encoding: null;
      env: Record<string, string>;
      name: string;
      rows: number;
    },
  ) => Pty;
}

export interface ExecHostOptions {
  /** Loads `node-pty` lazily; a host without it does not grant `exec.pty`. */
  loadPty?: () => Promise<PtyModule>;
  /** Spec §5: how long `TERM` waits before the tree is ended, without `exec.signals.posix`. */
  termGraceMs: number;
}

/** The exec capabilities this implementation can grant on this host (spec §7). */
export const execCapabilities = (pty: boolean): string[] => {
  const caps = ['exec'];
  if (pty) caps.push('exec.pty');
  // Children start in their own process group, which POSIX signals reach whole.
  if (!IS_WINDOWS) caps.push('exec.pgroup', 'exec.signals.posix');
  // TODO(executor-exec-hold): `exec.hold` (keeping a process and its output
  // across a dropped stream) is not implemented; a client asking for it is
  // not granted it. Revisit when a client reattaches after reconnects.
  return caps;
};

export class ExecHost {
  constructor(private readonly options: ExecHostOptions) {}

  open(start: ExecStart, context: StreamContext): StreamHandler {
    if (!context.granted.has('exec'))
      throw new Refusal(StatusCode.UNSUPPORTED, 'exec was not granted');
    if (start.argv.length === 0) throw new Refusal(StatusCode.INVALID, 'argv is empty');
    if (start.tty && !context.granted.has('exec.pty')) {
      throw new Refusal(StatusCode.UNSUPPORTED, 'exec.pty was not granted');
    }
    const stream = new ExecStream(context, this.options);
    void stream.start(start);
    return stream;
  }
}

type Running = { kind: 'pipe'; child: ChildProcess } | { kind: 'pty'; pty: Pty };

class ExecStream implements StreamHandler {
  private running?: Running;
  private ended = false;
  private exited = false;
  private readonly pending: ExecInput[] = [];
  /** Output sends in order, so `exited` never overtakes the last bytes. */
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly context: StreamContext,
    private readonly options: ExecHostOptions,
  ) {}

  async start(start: ExecStart) {
    const cwd = start.cwd || process.cwd();
    try {
      const stat = await fsp.stat(cwd);
      if (!stat.isDirectory()) throw new Error('not a directory');
    } catch {
      this.context.close(StatusCode.NOT_FOUND, `cwd ${cwd} is not a directory`);
      return;
    }
    const env = start.clearEnv
      ? { ...start.env }
      : { ...(process.env as Record<string, string>), ...start.env };
    const [file, ...args] = start.argv;
    const program = await resolveProgram(file, cwd, env.PATH ?? env.Path ?? '');
    if (!program) {
      this.context.close(StatusCode.NOT_FOUND, `${file}: command not found`);
      return;
    }
    if (this.ended) return;
    try {
      this.running = start.tty
        ? await this.spawnPty(program, args, cwd, env, start.tty.cols, start.tty.rows)
        : await this.spawnPipe(program, args, cwd, env, start.noStdin);
    } catch (error) {
      // A program that cannot start is refused before `started` (spec §5).
      const code = (error as NodeJS.ErrnoException).code;
      this.context.close(
        code === 'ENOENT' || code === 'EACCES' ? StatusCode.NOT_FOUND : StatusCode.INTERNAL,
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    const pid = this.running.kind === 'pty' ? this.running.pty.pid : (this.running.child.pid ?? 0);
    this.output({ case: 'started', value: { pid: BigInt(pid), process: '' } });
    for (const input of this.pending.splice(0)) this.input(input);
  }

  private async spawnPipe(
    program: string,
    args: string[],
    cwd: string,
    env: Record<string, string>,
    noStdin: boolean,
  ) {
    const stdio: StdioOptions = [noStdin ? 'ignore' : 'pipe', 'pipe', 'pipe'];
    const options: SpawnOptions = {
      cwd,
      // A new process group, so a signal reaches the whole command (`exec.pgroup`).
      detached: !IS_WINDOWS,
      env,
      stdio,
      windowsHide: true,
    };
    const child: ChildProcess = spawn(program, args, options);
    child.stdout?.on('data', (chunk: Buffer) => this.data(child.stdout!, 'stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => this.data(child.stderr!, 'stderr', chunk));
    child.stdin?.on('error', () => {
      // The command closed its stdin; later input is dropped.
    });
    // `close` comes after both the exit and the end of stdout and stderr (spec §5: end of stream).
    child.on('close', (code, signal) =>
      this.exit(code, signal ? signal.replace(/^SIG/, '') : undefined),
    );
    // `spawn` or `error` comes first: whether the program started at all.
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (error) => {
        this.exited = true;
        reject(error);
      });
    });
    return { child, kind: 'pipe' as const };
  }

  private async spawnPty(
    program: string,
    args: string[],
    cwd: string,
    env: Record<string, string>,
    cols: number,
    rows: number,
  ) {
    if (!this.options.loadPty) throw new Error('no PTY module');
    const ptyModule = await this.options.loadPty();
    const pty = ptyModule.spawn(program, args, {
      cols: cols || 80,
      cwd,
      encoding: null,
      env: { TERM: 'xterm-256color', ...env },
      name: env.TERM ?? 'xterm-256color',
      rows: rows || 24,
    });
    pty.onData((data) => {
      pty.pause();
      this.output({
        case: 'stdout',
        value: typeof data === 'string' ? Buffer.from(data) : data,
      }).finally(() => pty.resume());
    });
    pty.onExit(({ exitCode, signal }) => {
      const name = signal ? signalName(signal) : undefined;
      this.exit(name ? null : exitCode, name);
    });
    return { kind: 'pty' as const, pty };
  }

  private data(source: NodeJS.ReadableStream, which: 'stdout' | 'stderr', chunk: Buffer) {
    source.pause();
    this.output({ case: which, value: chunk }).finally(() => source.resume());
  }

  private output(body: OutputBody) {
    const next = this.chain.then(() =>
      this.context
        .send({ case: 'execOutput', value: create(ExecOutputSchema, { body }) })
        .catch(() => {
          // The stream or the session ended; the process is ended by `closed`.
        }),
    );
    this.chain = next;
    return next;
  }

  private exit(code: number | null, signal: string | undefined) {
    if (this.exited) return;
    this.exited = true;
    const status =
      signal === undefined
        ? { case: 'code' as const, value: code ?? 0 }
        : { case: 'signal' as const, value: signal };
    void this.output({ case: 'exited', value: { status } }).then(() =>
      this.context.close(StatusCode.OK),
    );
  }

  frame(frame: Frame) {
    if (frame.body.case !== 'execInput') {
      this.context.close(
        StatusCode.INVALID,
        `unexpected ${frame.body.case ?? 'empty'} frame on an exec stream`,
      );
      return;
    }
    if (!this.running) {
      this.pending.push(frame.body.value);
      return;
    }
    this.input(frame.body.value);
  }

  private input(input: ExecInput) {
    const running = this.running;
    if (!running || this.exited) return;
    const { body } = input;
    switch (body.case) {
      case 'stdin': {
        if (running.kind === 'pty') running.pty.write(Buffer.from(body.value));
        else running.child.stdin?.write(body.value);
        return;
      }
      case 'stdinEof': {
        // NOTICE: a PTY has no end of input; ^D is what a terminal sends, and
        // it ends input only for a program in canonical mode. REVIEW: spec §5
        // does not say what `stdin_eof` means with a PTY.
        if (running.kind === 'pty') running.pty.write('\u0004');
        else running.child.stdin?.end();
        return;
      }
      case 'signal': {
        this.signal(running, body.value);
        return;
      }
      case 'resize': {
        if (running.kind === 'pty')
          running.pty.resize(body.value.cols || 80, body.value.rows || 24);
        return;
      }
      default:
    }
  }

  private signal(running: Running, name: string) {
    const pid = running.kind === 'pty' ? running.pty.pid : running.child.pid;
    if (!pid) return;
    if (IS_WINDOWS) {
      this.windowsSignal(running, name);
      return;
    }
    const signal = `SIG${name}` as NodeJS.Signals;
    if (!(signal in osConstants.signals)) {
      void this.output({ case: 'signalUnsupported', value: name });
      return;
    }
    try {
      // The command's whole process group (`exec.pgroup`).
      process.kill(-pid, signal);
    } catch {
      // The group already exited; its exit is reported on its own.
    }
  }

  private windowsSignal(running: Running, name: string) {
    switch (name) {
      case 'INT': {
        if (running.kind === 'pty') {
          running.pty.write('\u0003');
          return;
        }
        // NOTICE: Node cannot send CTRL_BREAK_EVENT to a console group, so a
        // piped command on Windows cannot be interrupted.
        void this.output({ case: 'signalUnsupported', value: name });
        return;
      }
      case 'TERM': {
        // NOTICE: without CTRL_BREAK_EVENT the grace period is all a command
        // gets before its tree is ended (spec §5 table).
        setTimeout(() => this.windowsSignal(running, 'KILL'), this.options.termGraceMs).unref();
        return;
      }
      case 'KILL': {
        // TODO(executor-windows-exec): end the whole tree through a job object;
        // `taskkill /T /F` is the fallback the spec allows.
        const pid = running.kind === 'pty' ? running.pty.pid : running.child.pid;
        spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true });
        return;
      }
      case 'WINCH': {
        return;
      }
      default: {
        void this.output({ case: 'signalUnsupported', value: name });
      }
    }
  }

  /** The client closed the stream or the session ended: the command is ended (no `exec.hold`). */
  closed() {
    this.ended = true;
    const running = this.running;
    if (!running || this.exited) return;
    this.signal(running, 'KILL');
  }
}

/** Resolves `file` as a shell would: a path as given, a bare name through PATH. */
const resolveProgram = async (
  file: string,
  cwd: string,
  searchPath: string,
): Promise<string | undefined> => {
  if (file.includes('/') || (IS_WINDOWS && file.includes('\\'))) {
    return path.resolve(cwd, file);
  }
  const extensions = IS_WINDOWS ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of searchPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = path.join(dir, file + ext);
      try {
        await fsp.access(candidate, IS_WINDOWS ? fsConstants.F_OK : fsConstants.X_OK);
        return candidate;
      } catch {
        // Not here.
      }
    }
  }
  return undefined;
};

const signalName = (signal: number) => {
  for (const [name, number] of Object.entries(osConstants.signals)) {
    if (number === signal) return name.replace(/^SIG/, '');
  }
  return undefined;
};
