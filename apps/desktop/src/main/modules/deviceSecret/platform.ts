import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

import type { FocusedElementInfo, TerminalStateInfo } from '@lobechat/secret-channel';
import { systemPreferences } from 'electron';

const execFileAsync = promisify(execFile);

/**
 * JXA run by `osascript` that types into the focused element only if it is a
 * system password field. Check and keystroke happen in one script so focus
 * cannot move between them. The secret arrives on stdin as JSON, never in argv
 * (argv is readable by every process of this user through `ps`).
 */
export const SECURE_FIELD_TYPE_SCRIPT = `
function run() {
  const app = Application.currentApplication();
  app.includeStandardAdditions = true;
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const text = $.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding).js;
  const payload = JSON.parse(text);
  const se = Application('System Events');
  const proc = se.processes.whose({ frontmost: true })[0];
  let appName = '';
  let appPath = '';
  try { appName = String(proc.name()); } catch (e) {}
  try { appPath = String(proc.applicationFile().posixPath()); } catch (e) {}
  let role = '';
  let subrole = '';
  try {
    const el = proc.attributes.byName('AXFocusedUIElement').value();
    role = String(el.attributes.byName('AXRole').value() || '');
    try { subrole = String(el.attributes.byName('AXSubrole').value() || ''); } catch (e) {}
  } catch (e) {
    return JSON.stringify({ typed: false, role: '', subrole: '', appName, appPath });
  }
  const secure = subrole === 'AXSecureTextField' || role === 'AXSecureTextField';
  const sameApp = !payload.expectApp || payload.expectApp === appPath;
  if (payload.probeOnly || !secure || !sameApp) {
    return JSON.stringify({ typed: false, role, subrole, appName, appPath });
  }
  se.keystroke(payload.secret);
  return JSON.stringify({ typed: true, role, subrole, appName, appPath });
}
`;

/** The frontmost app, as the focus probe saw it. */
export interface FrontmostApp {
  name: string;
  /** Path of the app bundle; '' when it could not be read. */
  path: string;
}

export interface SecureFieldTypeResult {
  app: FrontmostApp;
  focused: FocusedElementInfo;
  typed: boolean;
}

/** Spawn shape this module needs; injected in tests. */
export type SpawnLike = typeof spawn;

/**
 * Type `secret` into the focused system password field on macOS. The secret is
 * written to the child's stdin and the local copies are left to the caller to
 * zero; the script refuses (typed: false) when focus is anything else, or when
 * `expectApp` is given and the frontmost app is another one. Without a secret
 * it only reports the focused element and app (a probe that types nothing).
 */
export const typeIntoSecureField = (
  secret: Uint8Array | undefined,
  { expectApp, spawnImpl = spawn }: { expectApp?: string; spawnImpl?: SpawnLike } = {},
): Promise<SecureFieldTypeResult> =>
  new Promise((resolve, reject) => {
    if (process.platform !== 'darwin') {
      reject(new Error('Typing into a password field is only supported on macOS'));
      return;
    }
    const child = spawnImpl(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', SECURE_FIELD_TYPE_SCRIPT],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    // stderr is drained but never surfaced: an osascript error can echo script input.
    child.stderr?.resume();
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error('Could not reach the focused input; check Accessibility permission'));
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as {
          appName?: string;
          appPath?: string;
          role: string;
          subrole: string;
          typed: boolean;
        };
        resolve({
          app: { name: parsed.appName ?? '', path: parsed.appPath ?? '' },
          focused: { role: parsed.role, subrole: parsed.subrole },
          typed: parsed.typed,
        });
      } catch {
        reject(new Error('Unexpected reply from the input check'));
      }
    });

    // JSON-encode on the way in; the buffer is a fresh copy we zero right after writing.
    const payload = Buffer.from(
      JSON.stringify(
        secret
          ? { ...(expectApp ? { expectApp } : {}), secret: new TextDecoder().decode(secret) }
          : { probeOnly: true },
      ),
      'utf8',
    );
    child.stdin?.end(payload, () => payload.fill(0));
  });

export type ExecFileLike = (file: string, args: string[]) => Promise<{ stdout: string }>;

const defaultExec: ExecFileLike = (file, args) => execFileAsync(file, args, { encoding: 'utf8' });

/** Whether `stty -a` output says ECHO is on. */
export const parseSttyEcho = (stty: string): boolean | undefined => {
  if (/(^|\s)-echo(\s|$)/.test(stty)) return false;
  if (/(^|\s)echo(\s|$)/.test(stty)) return true;
  return undefined;
};

/** Whether `stty -a` output says input is read line by line (ICANON). */
export const parseSttyLineMode = (stty: string): boolean => /(^|\s)icanon(\s|$)/.test(stty);

/** What a PTY is doing: its foreground program, that program's arguments and the echo state. */
export interface TerminalProbe extends TerminalStateInfo {
  /** The foreground program's arguments as `ps` reports them, split on whitespace. */
  argv: string[];
}

/**
 * The device path of the terminal `ps -o tty=` names, or undefined when it names none. macOS
 * prints `ttys004` (or a bare `s004`), Linux a pseudo-terminal as `pts/0` and a console as `tty1`;
 * no terminal is `??` on macOS and `?` on Linux.
 */
export const ttyDevicePath = (tty: string): string | undefined => {
  if (!tty || /^\?+$/.test(tty) || tty.includes('..')) return undefined;
  if (tty.startsWith('/dev/')) return tty;
  if (tty.startsWith('tty') || tty.startsWith('pts/')) return `/dev/${tty}`;
  return `/dev/tty${tty}`;
};

/**
 * Read what a PTY is doing from its shell pid: the foreground process group
 * leader's command and arguments, and how the tty takes input. Undefined
 * if any step fails, which the guard treats as a refusal.
 */
export const probeTerminalState = async (
  shellPid: number,
  exec: ExecFileLike = defaultExec,
): Promise<TerminalProbe | undefined> => {
  try {
    const { stdout: info } = await exec('/bin/ps', ['-o', 'tty=,tpgid=', '-p', String(shellPid)]);
    const [tty, tpgid] = info.trim().split(/\s+/);
    const ttyPath = ttyDevicePath(tty ?? '');
    if (!ttyPath || !tpgid || !/^\d+$/.test(tpgid)) return undefined;

    const { stdout: comm } = await exec('/bin/ps', ['-o', 'comm=', '-p', tpgid]);
    const { stdout: args } = await exec('/bin/ps', ['-o', 'args=', '-p', tpgid]);
    const flag = process.platform === 'darwin' ? '-f' : '-F';
    const { stdout: stty } = await exec('/bin/stty', ['-a', flag, ttyPath]);
    const echo = parseSttyEcho(stty);
    if (echo === undefined) return undefined;
    return {
      argv: args.trim().split(/\s+/).filter(Boolean),
      echo,
      foregroundCommand: comm.trim(),
      lineMode: parseSttyLineMode(stty),
    };
  } catch {
    return undefined;
  }
};

/**
 * Whether this app may read and drive other apps' inputs (macOS Accessibility).
 * Without it the focus probe reads nothing, which must not be reported as
 * "focus is on the wrong input". Does not prompt the person.
 */
export const hasAccessibilityAccess = (): boolean =>
  process.platform !== 'darwin' || systemPreferences.isTrustedAccessibilityClient(false);

/** Read the focused element and the frontmost app without typing anything. */
export const probeFocusedElement = async (
  spawnImpl: SpawnLike = spawn,
): Promise<Omit<SecureFieldTypeResult, 'typed'> | undefined> => {
  try {
    const { app, focused } = await typeIntoSecureField(undefined, { spawnImpl });
    return { app, focused };
  } catch {
    return undefined;
  }
};
