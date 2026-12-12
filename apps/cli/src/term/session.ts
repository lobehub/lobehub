import { EventEmitter } from 'node:events';

import { SerializeAddon } from '@xterm/addon-serialize';
import { type ITerminalAddon, Terminal } from '@xterm/headless';

import type { TermSessionInfo, TermSessionStatus } from './protocol';
import { toPlainText } from './text';

/** The part of a node-pty `IPty` a session uses, so tests can pass a fake. */
export interface PtyProcess {
  kill: (signal?: string) => void;
  onData: (listener: (data: string) => void) => unknown;
  onExit: (listener: (event: { exitCode: number; signal?: number }) => void) => unknown;
  readonly pid: number;
  resize: (cols: number, rows: number) => void;
  write: (data: string) => void;
}

/** Raw output kept for `read --since` and `wait`, in UTF-16 code units. */
export const OUTPUT_BUFFER_LIMIT = 1024 * 1024;
const SCROLLBACK_LINES = 5000;
/** How long after input ending in Enter its echo is expected; past it, assume none. */
export const ECHO_WINDOW_MS = 500;

export interface TermSessionOptions {
  cols: number;
  command: string;
  cwd: string;
  name: string;
  pty: PtyProcess;
  rows: number;
}

/**
 * One terminal: the PTY process, a headless terminal emulator that keeps what
 * the screen shows, and the raw output stream with absolute offsets.
 *
 * Offsets (`cursor`) count every code unit the process has written since it
 * started, so a reader that held cursor N gets exactly the output after it,
 * and learns when part of that was already dropped from the buffer.
 *
 * Events: `data` (raw chunk), `exit`, and `removed` once the host drops the
 * session (`lh term kill`), so waits and attached clients end with it.
 */
export class TermSession extends EventEmitter {
  readonly name: string;
  readonly command: string;
  readonly cwd: string;
  readonly createdAt = new Date();
  readonly pty: PtyProcess;

  cols: number;
  rows: number;
  status: TermSessionStatus = 'running';
  exitCode?: number;
  signal?: number;
  exitedAt?: Date;
  /** Output offset at the most recent input. */
  lastInputCursor = 0;
  /**
   * Where `wait` searches from by default: the most recent input, moved past
   * the line the terminal echoes back once input ending in Enter is answered,
   * so `send "make test" --enter` then `wait --for test` does not match the
   * typed command itself.
   */
  waitStart = 0;
  lastInputAt = 0;
  lastOutputAt = Date.now();
  attached = 0;

  /** The typed line whose echo is expected, while it may still arrive. */
  private pendingEcho?: string;

  private buffer = '';
  private bufferStart = 0;
  private readonly terminal: Terminal;
  private readonly serializer = new SerializeAddon();

  constructor(options: TermSessionOptions) {
    super();
    this.name = options.name;
    this.command = options.command;
    this.cwd = options.cwd;
    this.cols = options.cols;
    this.rows = options.rows;
    this.pty = options.pty;
    this.terminal = new Terminal({
      allowProposedApi: true,
      cols: options.cols,
      rows: options.rows,
      scrollback: SCROLLBACK_LINES,
    });
    // The addon's types name the browser Terminal; it supports the headless one too.
    this.terminal.loadAddon(this.serializer as unknown as ITerminalAddon);

    // Replies the emulator generates (cursor position, device attributes) go
    // back to the program, as a real terminal's would. While a person is
    // attached their terminal answers instead, so answering too would double it.
    this.terminal.onData((data) => {
      if (this.status === 'running' && this.attached === 0) this.pty.write(data);
    });
    options.pty.onData((data) => this.handleData(data));
    options.pty.onExit(({ exitCode, signal }) => {
      this.status = 'exited';
      this.exitCode = exitCode;
      this.signal = signal || undefined;
      this.exitedAt = new Date();
      this.emit('exit');
    });
  }

  /**
   * Input ending in Enter was sent and its echoed line has not finished yet.
   * `wait` holds off matching meanwhile, or it would match the typed text.
   */
  get echoPendingFor(): number {
    if (this.pendingEcho === undefined) return 0;
    const left = ECHO_WINDOW_MS - (Date.now() - this.lastInputAt);
    // No echo in time: the program turned it off (a password prompt).
    if (left <= 0) this.pendingEcho = undefined;
    return Math.max(0, left);
  }

  get cursor() {
    return this.bufferStart + this.buffer.length;
  }

  private handleData(data: string) {
    if (this.pendingEcho !== undefined) {
      const newline = data.indexOf('\n');
      if (newline !== -1) {
        // Skip the first line only when it really echoes what was typed; with
        // echo off it is already the program's answer.
        const line = toPlainText(this.since(this.lastInputCursor).output + data.slice(0, newline));
        if (line.includes(this.pendingEcho)) this.waitStart = this.cursor + newline + 1;
        this.pendingEcho = undefined;
      }
    }
    this.buffer += data;
    if (this.buffer.length > OUTPUT_BUFFER_LIMIT) {
      const drop = this.buffer.length - OUTPUT_BUFFER_LIMIT;
      this.buffer = this.buffer.slice(drop);
      this.bufferStart += drop;
    }
    this.lastOutputAt = Date.now();
    this.terminal.write(data);
    this.emit('data', data);
  }

  write(data: string) {
    if (this.status !== 'running') return false;
    this.lastInputCursor = this.cursor;
    this.waitStart = this.cursor;
    this.lastInputAt = Date.now();
    // The last typed line, when the input ends with Enter and typed anything.
    const typed = /[\n\r]$/.test(data) ? toPlainText(data).trim().split('\n').at(-1)?.trim() : '';
    this.pendingEcho = typed || undefined;
    this.pty.write(data);
    return true;
  }

  resize(cols: number, rows: number) {
    if (cols < 1 || rows < 1 || (cols === this.cols && rows === this.rows)) return;
    this.cols = cols;
    this.rows = rows;
    this.terminal.resize(cols, rows);
    if (this.status === 'running') this.pty.resize(cols, rows);
  }

  /** Raw output after `cursor`; `truncated` when part of it was already dropped. */
  since(cursor: number): { output: string; truncated: boolean } {
    const from = Math.max(0, cursor - this.bufferStart);
    return {
      output: this.buffer.slice(Math.min(from, this.buffer.length)),
      truncated: cursor < this.bufferStart,
    };
  }

  plainSince(cursor: number) {
    return toPlainText(this.since(cursor).output);
  }

  /** Resolves once the emulator has parsed everything written so far. */
  flush() {
    return new Promise<void>((resolve) => this.terminal.write('', resolve));
  }

  /** What the screen shows now, one line per row, trailing blank lines dropped. */
  async screen(): Promise<string> {
    await this.flush();
    const buffer = this.terminal.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < this.terminal.rows; row++) {
      lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '');
    }
    return trimTrailingBlankLines(lines).join('\n');
  }

  /** The last `count` rendered lines, scrollback included. */
  async tail(count: number): Promise<string> {
    await this.flush();
    const buffer = this.terminal.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < buffer.length; row++) {
      lines.push(buffer.getLine(row)?.translateToString(true) ?? '');
    }
    return trimTrailingBlankLines(lines).slice(-count).join('\n');
  }

  /**
   * Escape sequences that redraw the current screen, sent to a client on
   * attach. Serialized inside the write callback, so it holds exactly the
   * output emitted before this call and none emitted after.
   */
  snapshot(): Promise<string> {
    return new Promise((resolve) =>
      this.terminal.write('', () => resolve(this.serializer.serialize({ scrollback: 0 }))),
    );
  }

  kill(signal?: string) {
    if (this.status !== 'running') return;
    try {
      this.pty.kill(process.platform === 'win32' ? undefined : signal);
    } catch {
      // Already gone; the exit event settles the status.
    }
  }

  /**
   * End the program: SIGHUP as a closing terminal would send, then SIGKILL for
   * one that ignores it. Resolves once it exited or was sent SIGKILL.
   */
  terminate(graceMs = 2000): Promise<void> {
    if (this.status !== 'running') return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.kill('SIGKILL');
        resolve();
      }, graceMs);
      timer.unref();
      this.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      this.kill('SIGHUP');
    });
  }

  dispose() {
    this.terminal.dispose();
    this.removeAllListeners();
  }

  info(): TermSessionInfo {
    return {
      attached: this.attached,
      cols: this.cols,
      command: this.command,
      createdAt: this.createdAt.toISOString(),
      cursor: this.cursor,
      cwd: this.cwd,
      exitCode: this.exitCode,
      exitedAt: this.exitedAt?.toISOString(),
      name: this.name,
      pid: this.pty.pid,
      rows: this.rows,
      signal: this.signal,
      status: this.status,
    };
  }
}

const trimTrailingBlankLines = (lines: string[]) => {
  let end = lines.length;
  while (end > 0 && lines[end - 1].trim() === '') end--;
  return lines.slice(0, end);
};
