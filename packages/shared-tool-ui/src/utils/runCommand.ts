const SHELL_WRAPPER_PATTERN =
  /^(?:\/usr\/bin\/env\s+)?(?:\/\S+\/)?(?:bash|sh|zsh)\s+(?:-lc|-c|-l\s+-c)\s+(\S[\s\S]*)$/;

const stripOuterShellQuotes = (value: string) => {
  const trimmed = value.trim();
  if (trimmed.length < 2) return trimmed;

  const quote = trimmed[0];
  if ((quote !== '"' && quote !== "'") || trimmed.at(-1) !== quote) return trimmed;

  const body = trimmed.slice(1, -1);
  if (quote === "'") return body.replaceAll("'\\''", "'");

  return body
    .replaceAll('\\"', '"')
    .replaceAll('\\`', '`')
    .replaceAll('\\$', '$')
    .replaceAll('\\\\', '\\');
};

export const getRunCommandDisplayCommand = (command?: string) => {
  const trimmed = command?.trim() || '';
  if (!trimmed) return '';

  const match = trimmed.match(SHELL_WRAPPER_PATTERN);
  if (!match) return trimmed;

  return stripOuterShellQuotes(match[1]) || trimmed;
};

interface RunCommandOutputState {
  output?: string;
  stderr?: string;
  stdout?: string;
}

/** "Full stdout saved to: <path> (0 bytes)": a pointer at an empty log. */
const EMPTY_SAVED_LOG_LINE = /^Full (?:stdout|stderr) saved to: .+ \(0 bytes\)$/gm;

/**
 * The tool message body, trimmed to what the card does not already show. The
 * body is written for the model, so it can carry lines that are noise on a
 * card: a pointer at an empty saved log (rows written before such lines were
 * dropped), and a `Stderr:` section repeating the stderr block rendered right
 * below it.
 */
const cleanRunCommandBody = (content: string, stderr?: string): string => {
  let body = content.replaceAll(EMPTY_SAVED_LOG_LINE, '');
  if (stderr)
    body = body.replace(`Stderr:\n${stderr}`, '').replace(`Stderr:\n${stderr.trim()}`, '');

  return body.replaceAll(/\n{3,}/g, '\n\n').trim();
};

/**
 * The text a command card shows as the command's own output, next to a
 * separately rendered `stderr`.
 *
 * `stdout` is the canonical field. Writers stopped persisting `output` when it
 * only repeats `stdout` (Codex) or `stdout + stderr` (local shell), so newer
 * rows carry `stdout` alone while older rows carry both; legacy rows and
 * backends that never report `stdout` still fall back to `output`, then to the
 * tool message body.
 *
 * An empty `stdout` keeps falling back even when `stderr` is set: the body
 * carries the exit code and failure header (e.g. a stderr-only non-zero exit),
 * which the card would otherwise not show anywhere. A legacy `output` that is
 * exactly `stderr` is skipped for the same reason: it only repeats the stderr
 * block and would hide that header.
 */
export const getRunCommandStdout = (
  state: RunCommandOutputState | null | undefined,
  content?: string | null,
): string => {
  const stderr = state?.stderr?.trim();
  const output = stderr && state?.output?.trim() === stderr ? undefined : state?.output;

  if (state?.stdout || output) return state?.stdout || output || '';

  if (!content || (stderr && content.trim() === stderr)) return '';

  return cleanRunCommandBody(content, stderr ? state?.stderr : undefined);
};

/** The command ended, so a card without output can say there was none. */
export const isCommandFinished = (
  state?: { isBackground?: boolean; running?: boolean } | null,
): boolean => !!state && !state.running && !state.isBackground;

/**
 * How a command failed, for a row whose status icon only knows about tool
 * errors: a shell call that ran and exited non-zero is a delivered result, so
 * the icon stays a tick and the row has to say it. `undefined` when it did not
 * fail, or when the tool itself errored and the icon already shows it.
 */
export const getCommandFailure = (
  state?: { exitCode?: number | null; success?: boolean } | null,
  toolError?: unknown,
): string | true | undefined => {
  if (!state || toolError) return undefined;
  if (typeof state.exitCode === 'number' && state.exitCode !== 0) return `exit ${state.exitCode}`;
  return state.success === false ? true : undefined;
};
