import os from 'node:os';
import path from 'node:path';

import { resolveCliDirName } from '../constants/identity';

/**
 * Wire protocol between `lh term` commands and the term host.
 *
 * The host is a separate, long-lived process that owns every terminal session
 * on this machine, so a session outlives the shell call that started it, the
 * agent run, and a restart or upgrade of `lh connect`. Commands reach it over a
 * local socket (a Unix socket on macOS/Linux, a named pipe on Windows).
 *
 * Every connection sends one JSON line: `{ token, version, op, ...args }`. The
 * host answers with one JSON line (`{ ok: true, result }` or
 * `{ ok: false, code, error }`) and closes, except for `attach`, which keeps
 * the connection open and switches to {@link AttachFrame} lines both ways.
 *
 * Where the host listens and the token it expects live in a 0600 state file
 * in the CLI home (`state.ts`). The endpoint name is random per host start: a
 * Windows named pipe is reachable by name from any account, so a predictable
 * one could be claimed first by another user, who would then receive the
 * token and the caller's environment.
 *
 * Bump {@link TERM_PROTOCOL_VERSION} only for a breaking change: a host from an
 * older CLI keeps running across an upgrade and must still serve the new one.
 */
export const TERM_PROTOCOL_VERSION = 1;

export type TermSessionStatus = 'exited' | 'running';

export interface TermSessionInfo {
  /** Clients currently attached with `lh term attach`. */
  attached: number;
  cols: number;
  /** The command line as given, or the shell when none was. */
  command: string;
  createdAt: string;
  /** Offset of the end of the output, for `read --since` / `wait --since`. */
  cursor: number;
  cwd: string;
  exitCode?: number;
  exitedAt?: string;
  name: string;
  pid: number;
  rows: number;
  signal?: number;
  status: TermSessionStatus;
}

export interface TermNewArgs {
  cols?: number;
  /** Command line to run; the default shell runs interactively when absent. */
  command?: string;
  cwd: string;
  env: Record<string, string>;
  name?: string;
  rows?: number;
}

export interface TermSendArgs {
  /** Press Enter after the text and keys. */
  enter?: boolean;
  /** Named keys (`Enter`, `C-c`, `Up`, …) sent after the text. */
  keys?: string[];
  name: string;
  text?: string;
}

export type TermReadMode = 'screen' | 'since' | 'tail';

export interface TermReadArgs {
  cursor?: number;
  lines?: number;
  mode: TermReadMode;
  name: string;
  /** Keep ANSI escape sequences in `since` output. */
  raw?: boolean;
}

export interface TermReadResult {
  cursor: number;
  exitCode?: number;
  output: string;
  status: TermSessionStatus;
  /** `since` only: output before `cursor` was dropped from the buffer. */
  truncated?: boolean;
}

export interface TermWaitArgs {
  /** Wait for the process to exit. */
  exit?: boolean;
  /** Wait until no output arrives for this many milliseconds. */
  idleMs?: number;
  name: string;
  /** Regex matched against plain-text output produced after `since`. */
  pattern?: string;
  /** Start of the output to search; defaults to where the last input was sent. */
  since?: number;
  timeoutMs: number;
}

/** `killed`: the session was ended with `lh term kill` while waiting. */
export type TermWaitReason = 'exit' | 'idle' | 'killed' | 'match' | 'timeout';

export interface TermWaitResult {
  cursor: number;
  exitCode?: number;
  /** Plain-text output since the start of the wait window (the end, when long). */
  output: string;
  reason: TermWaitReason;
  status: TermSessionStatus;
}

export interface TermAttachArgs {
  cols?: number;
  name: string;
  rows?: number;
}

export type TermRequest =
  | ({ op: 'attach' } & TermAttachArgs)
  | ({ op: 'kill' } & { all?: boolean; name?: string })
  | ({ op: 'new' } & TermNewArgs)
  | ({ op: 'read' } & TermReadArgs)
  | ({ op: 'send' } & TermSendArgs)
  | ({ op: 'wait' } & TermWaitArgs)
  | { op: 'list' }
  | { op: 'ping' };

export type TermRequestEnvelope = TermRequest & { token: string; version: number };

export type TermErrorCode =
  | 'bad_request'
  | 'exists'
  | 'limit'
  | 'not_found'
  | 'not_running'
  | 'spawn_failed'
  | 'stopping'
  | 'unauthorized'
  | 'version_mismatch';

export type TermResponse =
  { code: TermErrorCode; error: string; ok: false } | { ok: true; result: unknown };

export interface TermHostInfo {
  pid: number;
  startedAt: string;
  version: string;
}

/** Frames on an attached connection: output/exit from the host, input/resize from the client. */
export type AttachFrame =
  | { d: string; t: 'i' }
  | { d: string; t: 'o' }
  | { code?: number; t: 'x' }
  | { cols: number; rows: number; t: 'r' };

/** Session names double as CLI arguments and log labels, so keep them shell-safe. */
export const SESSION_NAME_PATTERN = /^[\w][\w.-]{0,63}$/;

export const getTermHomeDir = () => path.join(os.homedir(), resolveCliDirName());

export const getTermLogPath = (home = getTermHomeDir()) => path.join(home, 'term.log');
