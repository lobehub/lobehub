import { getRunCommandDisplayCommand } from './runCommand';

/**
 * An `lh device` call a CLI agent ran from its shell. In Brain-Hand and remote
 * device workflows, agents interact with the user's machine through
 * `lh device exec|read|edit|write|cp|use`, so recognizing these commands lets
 * every shell tool surface (Claude Code, Codex, Local System, Cloud Sandbox)
 * render clean remote command chips, file pills, and native code diffs.
 */
export type DeviceCommand =
  | {
      command: string;
      cwd?: string;
      deviceId?: string;
      kind: 'exec';
    }
  | {
      cwd?: string;
      deviceId?: string;
      kind: 'read';
      limit?: number;
      offset?: number;
      paths: string[];
    }
  | {
      cwd?: string;
      deviceId?: string;
      dryRun?: boolean;
      kind: 'edit';
      newString?: string;
      oldString?: string;
      path: string;
    }
  | {
      append?: boolean;
      content?: string;
      cwd?: string;
      deviceId?: string;
      kind: 'write';
      path: string;
    }
  | {
      cwd?: string;
      deviceId?: string;
      dst: string;
      kind: 'cp';
      src: string;
    }
  | {
      clear?: boolean;
      cwd?: string;
      deviceId?: string;
      kind: 'use';
    };

export interface ParsedDeviceEditDiff {
  filePath: string;
  linesAdded: number;
  linesDeleted: number;
  newContent: string;
  oldContent: string;
}

export interface ParsedDeviceReadOutput {
  content: string;
  filePath?: string;
  truncatedNote?: string;
}

const COMMAND_SEPARATORS = new Set([';', '&', '|', '(', '\n']);
const ENV_ASSIGNMENT_PATTERN = /^[A-Z_]\w*=/i;
const DEVICE_SUBCOMMANDS = new Set(['cp', 'edit', 'exec', 'read', 'use', 'write']);
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_PATTERN = /\u001B\[[\d;?]*[ -/]*[@-~]/g;

interface RawToken {
  end: number;
  raw: string;
  start: number;
  value: string;
}

interface PendingHeredoc {
  delimiter: string;
  stripTabs: boolean;
}

const isLhBinary = (token: string) =>
  token === 'lh' || token.endsWith('/lh') || token === '$LOBEHUB_CLI' || token === '${LOBEHUB_CLI}';

const readHeredocOperator = (
  input: string,
  start: number,
): { end: number; heredoc: PendingHeredoc } | null => {
  if (!input.startsWith('<<', start) || input[start + 2] === '<' || input[start - 1] === '<')
    return null;

  let i = start + 2;
  const stripTabs = input[i] === '-';
  if (stripTabs) i += 1;
  while (input[i] === ' ' || input[i] === '\t') i += 1;

  const quote = input[i] === "'" || input[i] === '"' ? input[i] : '';
  if (quote) i += 1;
  const word = /^[\w.-]+/.exec(input.slice(i))?.[0];
  if (!word) return null;
  i += word.length;
  if (quote) {
    if (input[i] !== quote) return null;
    i += 1;
  }

  return { end: i, heredoc: { delimiter: word, stripTabs } };
};

const skipHeredocBodies = (input: string, start: number, pending: PendingHeredoc[]): number => {
  let i = start;
  for (const { delimiter, stripTabs } of pending) {
    while (i < input.length) {
      const lineEnd = input.indexOf('\n', i);
      const line = input.slice(i, lineEnd === -1 ? input.length : lineEnd);
      i = lineEnd === -1 ? input.length : lineEnd + 1;
      if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
    }
  }
  return i;
};

/**
 * Split a shell command into `[start, end)` simple-command segments on
 * unquoted, unescaped control operators and newlines while skipping heredoc
 * bodies. Tolerates unterminated trailing quotes so streaming tool arguments
 * still produce a usable command card.
 */
const getCommandSegments = (command: string): [number, number][] => {
  const segments: [number, number][] = [];
  let start = 0;
  let quote: '"' | "'" | undefined;
  let pendingHeredocs: PendingHeredoc[] = [];

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = undefined;
      else if (ch === '\\' && quote === '"') i += 1;
    } else if (ch === '\\') {
      i += 1;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '<') {
      const heredoc = readHeredocOperator(command, i);
      if (heredoc) {
        pendingHeredocs.push(heredoc.heredoc);
        i = heredoc.end - 1;
      }
    } else if (ch === '\n') {
      segments.push([start, i]);
      if (pendingHeredocs.length > 0) {
        const afterBody = skipHeredocBodies(command, i + 1, pendingHeredocs);
        pendingHeredocs = [];
        i = afterBody - 1;
        start = afterBody;
      } else {
        start = i + 1;
      }
    } else if (COMMAND_SEPARATORS.has(ch)) {
      segments.push([start, i]);
      start = i + 1;
    }
  }
  segments.push([start, command.length]);
  return segments;
};

/**
 * Tokenize a single simple-command segment while recording exact byte offsets
 * in the segment string. Tolerates unterminated trailing quotes so partial
 * streaming commands still parse cleanly.
 */
const tokenizeSegment = (segment: string): RawToken[] => {
  const tokens: RawToken[] = [];
  let i = 0;

  while (i < segment.length) {
    while (i < segment.length && /\s/.test(segment[i])) i += 1;
    if (i >= segment.length) break;

    const heredoc = segment[i] === '<' ? readHeredocOperator(segment, i) : null;
    if (heredoc) {
      i = heredoc.end;
      continue;
    }

    const start = i;
    let value = '';
    while (i < segment.length && !/\s/.test(segment[i])) {
      const ch = segment[i];
      if (ch === "'") {
        i += 1;
        while (i < segment.length && segment[i] !== "'") {
          value += segment[i];
          i += 1;
        }
        if (i < segment.length && segment[i] === "'") i += 1;
      } else if (ch === '"') {
        i += 1;
        while (i < segment.length && segment[i] !== '"') {
          if (segment[i] === '\\' && '"\\$`'.includes(segment[i + 1] ?? '')) {
            value += segment[i + 1];
            i += 2;
          } else {
            value += segment[i];
            i += 1;
          }
        }
        if (i < segment.length && segment[i] === '"') i += 1;
      } else if (ch === '\\') {
        if (i + 1 < segment.length) {
          value += segment[i + 1];
          i += 2;
        } else {
          i += 1;
        }
      } else {
        value += ch;
        i += 1;
      }
    }

    tokens.push({ end: i, raw: segment.slice(start, i), start, value });
  }

  return tokens;
};

const parseIntOption = (value?: string): number | undefined => {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
};

interface ParsedFlagScan {
  flags: Set<string>;
  options: Record<string, string>;
  positionals: RawToken[];
  restAfterDoubleDash?: string;
}

const scanSubcommandArgs = (
  segment: string,
  tokens: RawToken[],
  startIndex: number,
  valueOptions: Set<string>,
  boolFlags: Set<string>,
): ParsedFlagScan => {
  const options: Record<string, string> = {};
  const flags = new Set<string>();
  const positionals: RawToken[] = [];
  let restAfterDoubleDash: string | undefined;

  for (let i = startIndex; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.raw === '--') {
      restAfterDoubleDash = segment.slice(token.end).trim();
      break;
    }

    if (token.value.startsWith('--')) {
      const eqIdx = token.value.indexOf('=');
      if (eqIdx > 2) {
        const name = token.value.slice(0, eqIdx);
        const val = token.value.slice(eqIdx + 1);
        if (valueOptions.has(name)) {
          options[name] = val;
          continue;
        }
      }
      if (valueOptions.has(token.value)) {
        const next = tokens[i + 1];
        if (next) {
          options[token.value] = next.value;
          i += 1;
        }
        continue;
      }
      if (boolFlags.has(token.value)) {
        flags.add(token.value);
        continue;
      }
      continue;
    }

    if (token.value.startsWith('-') && token.value.length === 2) {
      if (valueOptions.has(token.value)) {
        const next = tokens[i + 1];
        if (next) {
          options[token.value] = next.value;
          i += 1;
        }
        continue;
      }
      if (boolFlags.has(token.value)) {
        flags.add(token.value);
        continue;
      }
      continue;
    }

    positionals.push(token);
  }

  return { flags, options, positionals, restAfterDoubleDash };
};

const EXEC_VALUE_OPTS = new Set([
  '--cwd',
  '-w',
  '--workspace',
  '-e',
  '--env',
  '--timeout',
  '--gateway',
  '--cols',
  '--rows',
]);
const EXEC_BOOL_FLAGS = new Set(['-t', '--tty', '--json', '--no-tty']);

const FS_SHARED_VALUE_OPTS = new Set(['-d', '--device', '--cwd', '--gateway', '--workspace']);
const READ_VALUE_OPTS = new Set([...FS_SHARED_VALUE_OPTS, '--offset', '--limit', '--image-dir']);
const READ_BOOL_FLAGS = new Set(['--raw', '--json']);

const EDIT_VALUE_OPTS = new Set([
  ...FS_SHARED_VALUE_OPTS,
  '--old',
  '--new',
  '--old-file',
  '--new-file',
]);
const EDIT_BOOL_FLAGS = new Set(['--all', '--dry-run', '--json']);

const WRITE_VALUE_OPTS = new Set([...FS_SHARED_VALUE_OPTS, '--content', '--file']);
const WRITE_BOOL_FLAGS = new Set(['--append', '--no-mkdir', '--json']);

const CP_VALUE_OPTS = new Set(FS_SHARED_VALUE_OPTS);
const CP_BOOL_FLAGS = new Set(['--json']);

const USE_VALUE_OPTS = new Set(['--cwd', '--workspace', '-w']);
const USE_BOOL_FLAGS = new Set(['--clear', '--json']);

const parseDeviceSegment = (
  segment: string,
  tokens: RawToken[],
  subIdx: number,
): DeviceCommand | undefined => {
  const sub = tokens[subIdx]?.value;
  if (!sub || !DEVICE_SUBCOMMANDS.has(sub)) return undefined;

  if (sub === 'exec') {
    const scan = scanSubcommandArgs(segment, tokens, subIdx + 1, EXEC_VALUE_OPTS, EXEC_BOOL_FLAGS);
    let deviceId: string | undefined;
    let innerCommand = scan.restAfterDoubleDash ?? '';

    if (scan.restAfterDoubleDash !== undefined) {
      deviceId = scan.positionals[0]?.value;
    } else if (scan.positionals.length >= 2) {
      // `lh device exec <deviceId> <cmd ...>` without `--`
      deviceId = scan.positionals[0].value;
      innerCommand = segment.slice(scan.positionals[1].start).trim();
    } else if (scan.positionals.length === 1) {
      // Could be a device id while streaming before `--`, or a bare single command.
      // Treat 16+ char hex/id-like tokens as deviceId so streaming doesn't flash raw IDs.
      const sole = scan.positionals[0].value;
      if (/^[\da-f]{16,}$/i.test(sole) || /^dev[_-]/i.test(sole)) {
        deviceId = sole;
      } else {
        innerCommand = sole;
      }
    }

    return {
      command: innerCommand,
      ...(scan.options['--cwd'] ? { cwd: scan.options['--cwd'] } : {}),
      ...(deviceId ? { deviceId } : {}),
      kind: 'exec',
    };
  }

  if (sub === 'read') {
    const scan = scanSubcommandArgs(segment, tokens, subIdx + 1, READ_VALUE_OPTS, READ_BOOL_FLAGS);
    const deviceId = scan.options['--device'] || scan.options['-d'];
    const offset = parseIntOption(scan.options['--offset']);
    const limit = parseIntOption(scan.options['--limit']);
    const paths = scan.positionals.map((t) => t.value).filter(Boolean);
    return {
      ...(scan.options['--cwd'] ? { cwd: scan.options['--cwd'] } : {}),
      ...(deviceId ? { deviceId } : {}),
      kind: 'read',
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {}),
      paths,
    };
  }

  if (sub === 'edit') {
    const scan = scanSubcommandArgs(segment, tokens, subIdx + 1, EDIT_VALUE_OPTS, EDIT_BOOL_FLAGS);
    const deviceId = scan.options['--device'] || scan.options['-d'];
    const path = scan.positionals[0]?.value || '';
    return {
      ...(scan.options['--cwd'] ? { cwd: scan.options['--cwd'] } : {}),
      ...(deviceId ? { deviceId } : {}),
      ...(scan.flags.has('--dry-run') ? { dryRun: true } : {}),
      kind: 'edit',
      ...(scan.options['--new'] !== undefined ? { newString: scan.options['--new'] } : {}),
      ...(scan.options['--old'] !== undefined ? { oldString: scan.options['--old'] } : {}),
      path,
    };
  }

  if (sub === 'write') {
    const scan = scanSubcommandArgs(
      segment,
      tokens,
      subIdx + 1,
      WRITE_VALUE_OPTS,
      WRITE_BOOL_FLAGS,
    );
    const deviceId = scan.options['--device'] || scan.options['-d'];
    const path = scan.positionals[0]?.value || '';
    return {
      ...(scan.flags.has('--append') ? { append: true } : {}),
      ...(scan.options['--content'] !== undefined ? { content: scan.options['--content'] } : {}),
      ...(scan.options['--cwd'] ? { cwd: scan.options['--cwd'] } : {}),
      ...(deviceId ? { deviceId } : {}),
      kind: 'write',
      path,
    };
  }

  if (sub === 'cp') {
    const scan = scanSubcommandArgs(segment, tokens, subIdx + 1, CP_VALUE_OPTS, CP_BOOL_FLAGS);
    const deviceId = scan.options['--device'] || scan.options['-d'];
    return {
      ...(scan.options['--cwd'] ? { cwd: scan.options['--cwd'] } : {}),
      ...(deviceId ? { deviceId } : {}),
      dst: scan.positionals[1]?.value || '',
      kind: 'cp',
      src: scan.positionals[0]?.value || '',
    };
  }

  if (sub === 'use') {
    const scan = scanSubcommandArgs(segment, tokens, subIdx + 1, USE_VALUE_OPTS, USE_BOOL_FLAGS);
    const deviceId = scan.positionals[0]?.value;
    return {
      ...(scan.flags.has('--clear') ? { clear: true } : {}),
      ...(scan.options['--cwd'] ? { cwd: scan.options['--cwd'] } : {}),
      ...(deviceId ? { deviceId } : {}),
      kind: 'use',
    };
  }

  return undefined;
};

/**
 * Detect an `lh device <exec|read|edit|write|cp|use>` call in command position.
 * For `lh device exec -- <cmd>`, preserves any chained remote shell operators
 * when the inner command itself was passed inside quotes, or slices the exact
 * inner command up to the end of the segment.
 */
export const getDeviceCommand = (command?: string): DeviceCommand | undefined => {
  const display = getRunCommandDisplayCommand(command);
  if (!display) return undefined;

  for (const [start, end] of getCommandSegments(display)) {
    const segment = display.slice(start, end);
    const tokens = tokenizeSegment(segment);
    if (tokens.length < 3) continue;

    let idx = 0;
    while (idx < tokens.length && ENV_ASSIGNMENT_PATTERN.test(tokens[idx].value)) idx += 1;

    const bin = tokens[idx];
    const group = tokens[idx + 1];
    if (!bin || !group) continue;
    if (!isLhBinary(bin.value) || group.value !== 'device') continue;

    const parsed = parseDeviceSegment(segment, tokens, idx + 2);
    if (parsed) return parsed;
  }

  return undefined;
};

export const stripRemotePrefix = (filePath: string): string =>
  filePath.startsWith('remote:') ? filePath.slice('remote:'.length) : filePath;

const stripAnsi = (value: string): string => value.replaceAll(ANSI_ESCAPE_PATTERN, '');

const extractUnifiedDiffText = (
  output: string,
): { diffText: string; jsonPath?: string } | undefined => {
  const cleaned = stripAnsi(output).trim();
  if (!cleaned) return undefined;

  if (cleaned.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned) as { diff?: unknown; path?: unknown };
      if (typeof parsed.diff === 'string' && parsed.diff.includes('@@')) {
        return {
          diffText: parsed.diff,
          jsonPath: typeof parsed.path === 'string' ? parsed.path : undefined,
        };
      }
    } catch {
      // Not JSON — fall through to plain unified diff parsing.
    }
  }

  const headerIdx = cleaned.search(/^--- /m);
  if (headerIdx === -1) return undefined;
  return { diffText: cleaned.slice(headerIdx) };
};

/**
 * Parse unified diff output produced by `lh device edit` (plain or `--json`)
 * into `oldContent` / `newContent` + line change stats for `@lobehub/ui`
 * `CodeDiff` and `DeviceCommandInspector`.
 */
export const parseDeviceEditDiff = (
  output?: string | null,
  fallback?: { filePath?: string; newString?: string; oldString?: string },
): ParsedDeviceEditDiff | undefined => {
  const extracted = output ? extractUnifiedDiffText(output) : undefined;
  if (extracted) {
    const lines = extracted.diffText.split(/\r?\n/);
    let filePath = extracted.jsonPath || fallback?.filePath || '';
    const oldLines: string[] = [];
    const newLines: string[] = [];
    let linesAdded = 0;
    let linesDeleted = 0;
    let inHunk = false;
    let hunkCount = 0;

    for (const line of lines) {
      if (line.startsWith('--- ')) {
        continue;
      }
      if (line.startsWith('+++ ')) {
        const rawPath = line.slice(4).trim();
        if (rawPath && rawPath !== '/dev/null') {
          filePath = rawPath.startsWith('b/') ? rawPath.slice(2) : rawPath;
        }
        continue;
      }
      if (line.startsWith('@@ ')) {
        if (hunkCount > 0) {
          oldLines.push('');
          newLines.push('');
        }
        inHunk = true;
        hunkCount += 1;
        continue;
      }
      if (!inHunk) continue;
      if (line.startsWith('+')) {
        newLines.push(line.slice(1));
        linesAdded += 1;
      } else if (line.startsWith('-')) {
        oldLines.push(line.slice(1));
        linesDeleted += 1;
      } else if (line.startsWith(' ')) {
        const body = line.slice(1);
        oldLines.push(body);
        newLines.push(body);
      }
    }

    if (hunkCount > 0 && (linesAdded > 0 || linesDeleted > 0)) {
      return {
        filePath,
        linesAdded,
        linesDeleted,
        newContent: newLines.join('\n'),
        oldContent: oldLines.join('\n'),
      };
    }
  }

  if (fallback?.oldString !== undefined && fallback?.newString !== undefined) {
    const oldLines = fallback.oldString.split(/\r?\n/);
    const newLines = fallback.newString.split(/\r?\n/);
    return {
      filePath: fallback.filePath || '',
      linesAdded: newLines.length,
      linesDeleted: oldLines.length,
      newContent: fallback.newString,
      oldContent: fallback.oldString,
    };
  }

  return undefined;
};

const NUMBERED_LINE_PATTERN = /^\s*\d+\| ?/;
const TRUNCATED_FOOTER_PATTERN =
  /^\.\.\. showing lines \d+-\d+ of \d+(?: \(pass --offset \d+ for more\))?$/;

/**
 * Clean single-file text output from `lh device read` (plain or `--json`),
 * stripping `   1| ` line-number gutters so `Highlighter` can syntax-highlight
 * the actual source code.
 */
export const parseDeviceReadOutput = (
  output?: string | null,
): ParsedDeviceReadOutput | undefined => {
  if (!output?.trim()) return undefined;
  const cleaned = stripAnsi(output);

  if (cleaned.trimStart().startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned) as {
        content?: unknown;
        endLine?: unknown;
        kind?: unknown;
        path?: unknown;
        startLine?: unknown;
        totalLines?: unknown;
        truncated?: unknown;
      };
      if (parsed.kind === 'text' && typeof parsed.content === 'string') {
        const stripped = stripReadLineNumbers(parsed.content);
        const truncatedNote =
          parsed.truncated &&
          typeof parsed.startLine === 'number' &&
          typeof parsed.endLine === 'number' &&
          typeof parsed.totalLines === 'number'
            ? `... showing lines ${parsed.startLine}-${parsed.endLine} of ${parsed.totalLines}`
            : undefined;
        return {
          content: stripped,
          filePath: typeof parsed.path === 'string' ? parsed.path : undefined,
          truncatedNote,
        };
      }
    } catch {
      // Fall through to plain text parsing.
    }
  }

  // Multi-file banner (`==> path <==`) or image/binary notices should stay in raw output view.
  if (/^==> .+ <==$/m.test(cleaned) || cleaned.startsWith('Image fetched from remote device')) {
    return undefined;
  }

  const lines = cleaned.replace(/\n$/, '').split(/\r?\n/);
  let truncatedNote: string | undefined;
  if (lines.length > 0 && TRUNCATED_FOOTER_PATTERN.test(lines.at(-1)!.trim())) {
    truncatedNote = lines.pop()!.trim();
  }

  return {
    content: stripReadLineNumbers(lines.join('\n')),
    truncatedNote,
  };
};

const stripReadLineNumbers = (text: string): string => {
  const lines = text.replace(/\n$/, '').split(/\r?\n/);
  const nonEmpty = lines.filter((line) => line.length > 0);
  if (nonEmpty.length === 0) return '';
  if (!nonEmpty.every((line) => NUMBERED_LINE_PATTERN.test(line))) return text;

  return lines.map((line) => line.replace(NUMBERED_LINE_PATTERN, '')).join('\n');
};
