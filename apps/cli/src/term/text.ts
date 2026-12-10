/**
 * Text helpers shared by the term host and its commands: named keys to the
 * bytes a terminal sends, ANSI stripping for plain-text reads, and building one
 * shell command line from argv.
 */

const NAMED_KEYS: Record<string, string> = {
  backspace: '\u007F',
  bs: '\u007F',
  delete: '\u001B[3~',
  del: '\u001B[3~',
  down: '\u001B[B',
  end: '\u001B[F',
  enter: '\r',
  esc: '\u001B',
  escape: '\u001B',
  home: '\u001B[H',
  left: '\u001B[D',
  pagedown: '\u001B[6~',
  pageup: '\u001B[5~',
  pgdn: '\u001B[6~',
  pgup: '\u001B[5~',
  return: '\r',
  right: '\u001B[C',
  space: ' ',
  tab: '\t',
  up: '\u001B[A',
};

/**
 * Bytes for one named key: `Enter`, `Tab`, `Esc`, `Up`, `C-c` (Ctrl+C),
 * `M-x` (Alt+X), `F1`…`F12`. Case-insensitive. Throws on an unknown name so a
 * typo never reaches the program as literal text.
 */
export const keyToSequence = (key: string): string => {
  const trimmed = key.trim();
  const lower = trimmed.toLowerCase();
  if (lower in NAMED_KEYS) return NAMED_KEYS[lower];

  const ctrl = /^(?:c|ctrl)-(.)$/i.exec(trimmed);
  if (ctrl) {
    const char = ctrl[1].toLowerCase();
    if (char >= 'a' && char <= 'z') return String.fromCodePoint(char.codePointAt(0)! - 96);
    const special: Record<string, string> = {
      ' ': '\u0000',
      '@': '\u0000',
      '[': '\u001B',
      '\\': '\u001C',
      ']': '\u001D',
      '^': '\u001E',
      '_': '\u001F',
    };
    if (char in special) return special[char];
  }

  const meta = /^(?:m|alt)-(.)$/i.exec(trimmed);
  if (meta) return `\u001B${meta[1]}`;

  const fn = /^f(\d{1,2})$/i.exec(trimmed);
  if (fn) {
    const n = Number(fn[1]);
    const fnKeys = [
      'OP',
      'OQ',
      'OR',
      'OS',
      '[15~',
      '[17~',
      '[18~',
      '[19~',
      '[20~',
      '[21~',
      '[23~',
      '[24~',
    ];
    if (n >= 1 && n <= 12) return `\u001B${fnKeys[n - 1]}`;
  }

  throw new Error(
    `Unknown key "${key}". Use Enter, Tab, Esc, Space, Backspace, Delete, Up, Down, Left, Right, Home, End, PageUp, PageDown, F1-F12, C-<letter> or M-<char>.`,
  );
};

// CSI / OSC / DCS / other two-byte escapes, plus stray control characters
// other than newline and tab.
const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /\u001B(?:\[[\d:;<=>?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[PX^_][^\u001B]*\u001B\\|[@-Z\\-_])/g;
// eslint-disable-next-line no-control-regex
const CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Plain text for an agent to read: escape sequences dropped, CRLF normalized,
 * and a line redrawn with bare `\r` (a progress bar) reduced to its last state.
 */
export const toPlainText = (raw: string): string =>
  raw
    .replaceAll(ANSI_PATTERN, '')
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) => {
      const parts = line.split('\r').filter((part) => part.length > 0);
      return parts.length > 0 ? parts.at(-1)! : '';
    })
    .join('\n')
    .replaceAll(CONTROL_PATTERN, '');

const quotePosix = (arg: string) =>
  /^[\w%+,./:=@-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;

const quotePowerShell = (arg: string) =>
  /^[\w%+,./:=@-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "''")}'`;

/**
 * One command line from argv. A single argument is taken as a whole command
 * line (`lh term new -- "npm run dev | tee log"`); several are quoted for the
 * shell that will run them.
 */
export const joinCommandLine = (
  argv: string[],
  platform: NodeJS.Platform = process.platform,
): string => {
  if (argv.length === 1) return argv[0];
  if (platform !== 'win32') return argv.map(quotePosix).join(' ');
  const [program, ...args] = argv.map(quotePowerShell);
  // PowerShell prints a quoted string instead of running it; `&` invokes it.
  return [program.startsWith("'") ? `& ${program}` : program, ...args].join(' ');
};

/**
 * The program and arguments that run a command line (or an interactive shell
 * when there is none): `$SHELL -c` on macOS/Linux, PowerShell on Windows.
 */
export const resolveShellLaunch = (
  commandLine: string | undefined,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): { args: string[]; file: string } => {
  if (platform === 'win32') {
    const file = 'powershell.exe';
    return commandLine
      ? { args: ['-NoLogo', '-NoProfile', '-Command', commandLine], file }
      : { args: ['-NoLogo'], file };
  }
  const file = env.SHELL || '/bin/sh';
  return commandLine ? { args: ['-c', commandLine], file } : { args: ['-i'], file };
};
