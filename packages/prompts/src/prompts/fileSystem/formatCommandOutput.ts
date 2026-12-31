export interface FormatCommandOutputParams {
  /**
   * Whether this backend's `getCommandOutput` schema actually offers a
   * `timeout`. Off by default: advising the reader to wait longer in one call
   * is worse than silence when the tool it is holding cannot do that.
   */
  canWaitLonger?: boolean;
  /** Read position after this observation, echoed so the next read can pass `since`. */
  cursor?: string;
  durationMs?: number;
  error?: string;
  exitCode?: number;
  /**
   * The regex the caller applied to the output lines, when it applied one. Only
   * used to explain an empty render: filtered-to-nothing and wrote-nothing are
   * otherwise the same blank result.
   */
  filter?: string;
  /** The wait ended early: the running command printed nothing for a while. */
  idle?: boolean;
  /** The wait ended because new output matched `wait_for`. */
  matched?: boolean;
  output?: string;
  outputFiles?: CommandOutputFiles;
  /**
   * Whether the command was still executing at observation time. Resolved by the
   * caller (which knows the service's own lifecycle reporting) rather than
   * inferred here, so a service that reports liveness directly is believed.
   */
  running?: boolean;
  /** Session id to poll or kill, echoed back so a still-running result is actionable. */
  shellId?: string;
  /** The signal that terminated the command, when one did. */
  signal?: string;
  stderr?: string;
  stdout?: string;
  success: boolean;
}

/**
 * What to do about a command that is still running. Said once, here, so
 * `runCommand` and `getCommandOutput` give the same advice.
 *
 * The order matters: a command stuck on a prompt is the case the caller could
 * not foresee and that waiting never fixes, so it comes first.
 */
export const formatRunningHints = ({
  canWaitLonger,
  cursor,
  idle,
}: {
  canWaitLonger?: boolean;
  cursor?: string;
  idle?: boolean;
}): string => {
  const lines: string[] = [];
  if (idle) {
    lines.push(
      'It may be waiting for input (a y/N confirm, a password, a pager or an editor) — check the last lines of output. If it is, kill it with `killCommand` and re-run it non-interactively (e.g. `--yes`, `CI=1`, `GIT_EDITOR=true`, `| cat`). If it is just quiet, wait for it with getCommandOutput.',
    );
  }
  if (canWaitLonger) {
    lines.push(
      'To wait, call getCommandOutput once with a long `timeout` (up to 600000 ms) — it returns as soon as the command exits, or when new output matches `wait_for`. Do not poll with short timeouts; `killCommand` ends the session.',
    );
  } else {
    lines.push('Give it time before checking again; `killCommand` ends the session.');
  }
  if (cursor) {
    lines.push(
      `cursor: ${cursor} — pass it as \`since\` so the next read returns only output written after this one.`,
    );
  }
  return lines.join('\n');
};

const formatDuration = (durationMs: number): string => {
  const seconds = Math.max(0, Math.round(durationMs / 1000));
  return `${seconds}s`;
};

export const formatCommandOutputFileSize = (size?: number): string => {
  if (typeof size !== 'number' || !Number.isFinite(size)) return 'unknown size';
  const kb = size / 1024;
  if (kb < 1) return `${size} bytes`;
  if (kb < 1024) return `${kb.toFixed(1).replace(/\.0$/, '')}KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1).replace(/\.0$/, '')}MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(1).replace(/\.0$/, '')}GB`;
};

interface CommandOutputFile {
  path: string;
  size?: number;
  truncated?: boolean;
}

export interface CommandOutputFiles {
  stderr?: CommandOutputFile;
  stdout?: CommandOutputFile;
}

/**
 * Whether a saved log is worth pointing at. A 0-byte log holds nothing to
 * read, and its line ("… stdout.log (0 bytes)") only buries the real result
 * under a path; an unknown size is kept, since it may hold output.
 */
export const hasCommandOutputFile = (file?: CommandOutputFile): file is CommandOutputFile =>
  !!file?.path && (file.truncated || file.size !== 0);

/** One line per non-empty saved log, stdout first. */
export const formatCommandOutputFiles = (outputFiles?: CommandOutputFiles): string[] =>
  (['stdout', 'stderr'] as const).flatMap((stream) => {
    const file = outputFiles?.[stream];
    if (!hasCommandOutputFile(file)) return [];
    const size = formatCommandOutputFileSize(file.size);
    const label = stream === 'stdout' ? 'Stdout' : 'Stderr';
    return [
      file.truncated
        ? `${label} too large (${size}). Full ${stream} saved to: ${file.path}`
        : `Full ${stream} saved to: ${file.path} (${size})`,
    ];
  });

/**
 * Render one observation of a shell session for the model.
 *
 * The header has to state the lifecycle, because every other field reads the
 * same in both states: a command still buffering its first byte and a command
 * that exited 0 having printed nothing both produce an empty output and a
 * 0-byte log. Left unstated, the reader's only way to tell them apart is to go
 * hunting through `ps`/`pgrep` — or to poll the same session until a repeat
 * guard cuts it off. `formatCommandResult` (the `runCommand` side) has always
 * named the state; this is the same vocabulary so both tools read alike.
 */
export const formatCommandOutput = ({
  canWaitLonger,
  cursor,
  durationMs,
  idle,
  matched,
  success,
  exitCode,
  filter,
  output,
  outputFiles,
  running,
  shellId,
  signal,
  stderr,
  stdout,
  error,
}: FormatCommandOutputParams): string => {
  const hasNonZeroExit = exitCode !== undefined && exitCode !== 0;

  const header = (): string => {
    // `success` is the envelope — the observation came back. It says nothing
    // about the command, which is what `running`/`exitCode` are for.
    if (!success) return `Failed: ${error}`;
    if (running) {
      const lines = [
        idle
          ? 'Command is still running but has printed nothing for a while.'
          : matched
            ? 'Command is still running; new output matched `wait_for`.'
            : 'Command is still running.',
      ];
      if (shellId) lines.push(`shell_id: ${shellId}`);
      return lines.join('\n');
    }
    if (hasNonZeroExit) return `Command failed with exit code ${exitCode}`;
    if (exitCode === 0) return 'Command completed successfully.';
    // Finished without an exit code — killed. Naming the signal matters: the
    // agent usually sent it, and "terminated" answers a question that
    // "Output retrieved." leaves open.
    if (signal) return `Command was terminated by ${signal}`;
    // No lifecycle reported at all: say only what we know.
    return 'Output retrieved.';
  };

  const parts: string[] = [header()];

  if (success && running) parts.push(formatRunningHints({ canWaitLonger, cursor, idle }));

  if (durationMs !== undefined && Number.isFinite(durationMs)) {
    // The same field means elapsed-so-far while running and total once exited.
    const elapsed = formatDuration(durationMs);
    parts.push(running ? `Elapsed: ${elapsed}` : `Duration: ${elapsed}`);
  }
  parts.push(...formatCommandOutputFiles(outputFiles));
  if (output) parts.push(`Output:\n${output}`);
  if (stdout) parts.push(`Stdout:\n${stdout}`);
  if (stderr) parts.push(`Stderr:\n${stderr}`);
  if (error && success) parts.push(`Error: ${error}`);

  // Nothing rendered above the fold has to be explained, or silence gets read
  // as a clean run. Three different causes look identical without this.
  if (!output && !stdout && !stderr) {
    const bytesOnDisk = (outputFiles?.stdout?.size ?? 0) + (outputFiles?.stderr?.size ?? 0);
    if (filter && bytesOnDisk > 0) {
      parts.push(
        `(filter ${JSON.stringify(filter)} matched no lines — call again without \`filter\` to see the raw output)`,
      );
    } else if (running) {
      parts.push('(no output yet)');
    } else if (exitCode !== undefined || signal) {
      parts.push('(no output)');
    }
  }

  return parts.join('\n\n');
};
