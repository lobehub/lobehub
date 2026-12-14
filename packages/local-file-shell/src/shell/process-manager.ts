import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { GetCommandOutputParams, GetCommandOutputResult, KillCommandResult } from '../types';
import type { ShellBackend, ShellHandle, ShellOutputFile, ShellOutputFiles } from './backend';
import { ChildProcessBackend } from './child-process-backend';
import { decodeClixml } from './clixml';
import { buildOutputPreview, readOutputRange } from './utils';

export const DEFAULT_OBSERVATION_TIMEOUT_MS = 60_000;
/**
 * Ceiling on a single observation window. Sized for the real unit of work an
 * agent waits on — a test suite, a build, an install — because the alternative
 * to waiting once is polling, and every poll costs a full LLM turn with the
 * whole conversation replayed into it. Stays well inside the dispatcher's own
 * ceiling (`MAX_TIMEOUT_MS`, 800s) so the wait can never outlive the call
 * carrying it.
 */
export const MAX_OBSERVATION_TIMEOUT_MS = 600_000;
/**
 * Slice held back from the caller's budget. The same `timeout` value sets the
 * dispatcher's deadline *and* this wait, and after the wait we still have to
 * drain the pipes, read the output files and make the trip home — so a wait
 * that spent the entire budget would be aborted right as it produced an answer,
 * charging the agent the full wait for nothing.
 *
 * Proportional, with both ends pinned. The floor is what the transport alone
 * costs: the renderer's client executor gives up 500ms before the server's
 * deadline (`clientToolExecution`'s `SAFETY_BUFFER_MS`), so anything less than
 * that is budget we never had. The ceiling keeps a ten-minute wait from
 * surrendering a minute of itself.
 */
const OBSERVATION_TIMEOUT_HEADROOM_RATIO = 0.1;
const MIN_OBSERVATION_TIMEOUT_HEADROOM_MS = 600;
const MAX_OBSERVATION_TIMEOUT_HEADROOM_MS = 5_000;

/**
 * The margin never eats more than half the budget. Below the dispatcher's
 * minimum (`MIN_TIMEOUT_MS`, 1s) there is no transport left to protect — such a
 * budget only ever arrives from an in-process caller asking for a short,
 * deliberate peek, and a peek that never waits is not a peek.
 */
const MAX_OBSERVATION_TIMEOUT_HEADROOM_RATIO = 0.5;

/**
 * What is left of `budget` once the trip home is paid for. Continuous and
 * monotonic in `budget` — a caller that asks for more must never get a shorter
 * wait, which is what a subtract-a-constant margin fails at around its own
 * threshold.
 */
const resolveWaitTimeout = (budget: number): number => {
  const headroom = Math.min(
    Math.max(
      Math.ceil(budget * OBSERVATION_TIMEOUT_HEADROOM_RATIO),
      MIN_OBSERVATION_TIMEOUT_HEADROOM_MS,
    ),
    MAX_OBSERVATION_TIMEOUT_HEADROOM_MS,
    budget * MAX_OBSERVATION_TIMEOUT_HEADROOM_RATIO,
  );

  return Math.max(budget - headroom, 0);
};
/**
 * `runCommand` returns early when a still-running command has written nothing
 * for this long. A command waiting on input nobody will type — a `[y/N]`, a
 * password prompt, a pager, an editor — otherwise holds the caller for its
 * whole wait window and then for every later wait, because nothing about it
 * changes. Twenty seconds is long enough for most quiet build steps to print
 * again and short enough that a stuck prompt is noticed while it still matters.
 */
export const DEFAULT_RUN_COMMAND_IDLE_TIMEOUT_MS = 20_000;
/** How often a wait checks the output files for growth or a `wait_for` match. */
const OUTPUT_POLL_INTERVAL_MS = 250;
/** Most new output scanned per poll for `wait_for`; older bytes were scanned before. */
const WAIT_FOR_SCAN_MAX_BYTES = 64 * 1024;
/** Kept from the previous scan so a match split across two polls is still found. */
const WAIT_FOR_CARRY_CHARS = 4096;

/** `<stdout bytes>:<stderr bytes>` — what the caller has already been shown. */
export const formatOutputCursor = (stdout: number, stderr: number): string => `${stdout}:${stderr}`;

export const parseOutputCursor = (
  cursor: string | undefined,
): { stderr: number; stdout: number } | undefined => {
  if (typeof cursor !== 'string') return undefined;
  const match = /^(\d+):(\d+)$/.exec(cursor.trim());
  if (!match) return undefined;
  return { stderr: Number(match[2]), stdout: Number(match[1]) };
};

const fileSize = (filePath: string): number => {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
};

const compileWaitFor = (pattern: string | undefined): RegExp | undefined => {
  if (!pattern) return undefined;
  try {
    return new RegExp(pattern, 'm');
  } catch {
    return undefined;
  }
};

const RUN_COMMAND_HEAD_RATIO = 0.2;
const GET_COMMAND_OUTPUT_HEAD_RATIO = 0;
const OUTPUT_PREVIEW_TOTAL_MAX_BYTES = 22 * 1024;
const OUTPUT_PREVIEW_STREAM_MAX_BYTES = 18 * 1024;
const OUTPUT_PREVIEW_SECONDARY_MIN_BYTES = 4 * 1024;

export type { ShellOutputFile, ShellOutputFiles } from './backend';

export interface ShellProcess {
  /** Backend that spawned the command; defaults to the manager's own. */
  backend?: ShellBackend;
  closed?: Promise<void>;
  closedAt?: number;
  endedAt?: number;
  exitCode: number | null;
  outputFiles: ShellOutputFiles;
  process: ShellHandle;
  spawnError?: Error;
  startedAt?: number;
}

const shellOwnerPid = (shellId: string): number | undefined => {
  const match = /^sh-[\da-f]+-([\da-z]+)-\d+$/.exec(shellId);
  return match ? Number.parseInt(match[1], 36) : undefined;
};

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Not-found text for a shell id this process never issued. Shell ids travel
 * through the model and the device gateway, so a lookup can land on a device
 * process other than the one that started the command (the app restarted, or
 * two device processes are connected for the same machine). Say so, so the
 * model re-runs the command instead of debugging a command that may be fine.
 * The id carries the issuing pid, so a lookup can tell a live sibling process
 * (status unknown here) from one that is gone.
 */
const shellNotFoundError = (shellId: string): string => {
  const ownerPid = shellOwnerPid(shellId);
  if (ownerPid && ownerPid !== process.pid && isProcessAlive(ownerPid)) {
    return `Shell ID ${shellId} belongs to another running device process (pid ${ownerPid}); its output is not available here.`;
  }
  return `Shell ID ${shellId} not found in this device process. It may have been started by a different or restarted process; its output is not available here.`;
};

export interface ShellSettledOutcome {
  exitCode: number | null;
  signal: string | null;
}

export type ShellSettledListener = (shellId: string, outcome: ShellSettledOutcome) => void;

export class ShellProcessManager {
  /** Default backend for commands spawned through this manager. */
  readonly backend: ShellBackend;

  private nextShellId = 1;

  /**
   * Per-instance random prefix for shell ids. A bare counter restarts at 1 in
   * every process, so `sh-3` from one device process named an unrelated
   * command in another and getCommandOutput returned that command's output.
   * The prefix makes an id from another process miss (not found) instead.
   */
  private readonly shellIdToken = randomBytes(3).toString('hex');

  private readonly outputRunDir: string;

  private processes = new Map<string, ShellProcess>();

  private readonly settledListeners = new Set<ShellSettledListener>();

  /** Includes commands whose observation window ended but whose process is still running. */
  get activeCount(): number {
    return [...this.processes.values()].filter(
      (entry) =>
        entry.process.exitCode === null &&
        entry.exitCode === null &&
        !entry.process.signalCode &&
        !entry.spawnError &&
        entry.closedAt === undefined,
    ).length;
  }

  constructor(outputRoot?: string, backend: ShellBackend = new ChildProcessBackend()) {
    this.backend = backend;
    const date = new Date();

    this.outputRunDir = path.join(
      path.resolve(outputRoot ?? path.join(os.tmpdir(), 'lobehub', 'shell')),
      `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`,
      process.pid.toString(),
    );
    fs.mkdirSync(this.outputRunDir, { mode: 0o700, recursive: true });
  }

  createShellId(): string {
    return `sh-${this.shellIdToken}-${process.pid.toString(36)}-${this.nextShellId++}`;
  }

  createOutputFiles(shellId: string): ShellOutputFiles {
    const outputDir = path.join(this.outputRunDir, shellId);
    fs.mkdirSync(outputDir, { mode: 0o700, recursive: true });

    return {
      stderr: this.createOutputFile(path.join(outputDir, 'stderr.log')),
      stdout: this.createOutputFile(path.join(outputDir, 'stdout.log')),
    };
  }

  createOutputFile(outputPath: string): ShellOutputFile {
    const fd =
      process.platform === 'win32'
        ? fs.openSync(outputPath, 'w', 0o600)
        : fs.openSync(
            outputPath,
            fs.constants.O_APPEND |
              fs.constants.O_CREAT |
              fs.constants.O_TRUNC |
              fs.constants.O_WRONLY |
              (fs.constants.O_NOFOLLOW ?? 0),
            0o600,
          );

    return {
      fd,
      path: outputPath,
    };
  }

  getOutputFilesInfo(outputFiles: ShellOutputFiles): GetCommandOutputResult['output_files'] {
    return {
      stderr: this.getOutputFileInfo(outputFiles.stderr),
      stdout: this.getOutputFileInfo(outputFiles.stdout),
    };
  }

  onSettled(listener: ShellSettledListener): () => void {
    this.settledListeners.add(listener);
    return () => {
      this.settledListeners.delete(listener);
    };
  }

  private notifySettled(shellId: string, outcome: ShellSettledOutcome): void {
    for (const listener of this.settledListeners) {
      try {
        listener(shellId, outcome);
      } catch (error) {
        console.error('[ShellProcessManager] settled listener failed:', error);
      }
    }
  }

  register(shellId: string, shellProcess: ShellProcess): void {
    shellProcess.startedAt ??= Date.now();
    if (shellProcess.exitCode !== null || shellProcess.process.exitCode !== null) {
      shellProcess.endedAt ??= Date.now();
    }

    const markEnded = () => {
      shellProcess.endedAt ??= Date.now();
    };

    shellProcess.process.once('exit', markEnded);
    shellProcess.process.once('error', markEnded);
    // Wait for the child stdio streams to close before reading the final output.
    // The process may emit "exit" before inherited streams finish flushing.
    shellProcess.closed =
      shellProcess.closedAt === undefined
        ? new Promise<void>((resolve) => {
            shellProcess.process.once('close', (code?: number | null, signal?: string | null) => {
              shellProcess.closedAt ??= Date.now();
              shellProcess.endedAt ??= shellProcess.closedAt;
              this.closeOutputFiles(shellProcess.outputFiles);
              resolve();
              this.notifySettled(shellId, {
                exitCode: code ?? shellProcess.exitCode ?? shellProcess.process.exitCode ?? null,
                signal: signal ?? shellProcess.process.signalCode ?? null,
              });
            });
          })
        : Promise.resolve();
    this.processes.set(shellId, shellProcess);
  }

  async getRunCommandOutput(params: GetCommandOutputParams): Promise<GetCommandOutputResult> {
    return this.observeOutput(params, RUN_COMMAND_HEAD_RATIO);
  }

  async getOutput(params: GetCommandOutputParams): Promise<GetCommandOutputResult> {
    return this.observeOutput(params, GET_COMMAND_OUTPUT_HEAD_RATIO);
  }

  private async observeOutput(
    { filter, idle_timeout, shell_id, since, timeout, wait_for }: GetCommandOutputParams,
    headRatio: number,
  ): Promise<GetCommandOutputResult> {
    const shellProcess = this.processes.get(shell_id);
    if (!shellProcess) {
      return {
        error: shellNotFoundError(shell_id),
        output: '',
        running: false,
        stderr: '',
        stdout: '',
        success: false,
      };
    }

    const { process: handle } = shellProcess;
    const { stderr: stderrFile, stdout: stdoutFile } = shellProcess.outputFiles;
    const startCursor = parseOutputCursor(since);

    let exitCode = handle.exitCode ?? shellProcess.exitCode;
    let idle = false;
    let matched = false;
    // A signal-terminated child (killCommand on POSIX) never gets an exitCode
    // and its 'exit' event has already fired — waiting would just burn the
    // full observation timeout before returning the killed command's output.
    if (exitCode === null && handle.signalCode == null) {
      const budget =
        typeof timeout === 'number' && Number.isFinite(timeout)
          ? Math.min(Math.max(Math.trunc(timeout), 0), MAX_OBSERVATION_TIMEOUT_MS)
          : DEFAULT_OBSERVATION_TIMEOUT_MS;
      const waitTimeout = resolveWaitTimeout(budget);
      const idleTimeout =
        typeof idle_timeout === 'number' && Number.isFinite(idle_timeout) && idle_timeout > 0
          ? Math.trunc(idle_timeout)
          : undefined;
      const waitFor = compileWaitFor(wait_for);

      if (waitTimeout > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let poller: ReturnType<typeof setInterval> | undefined;
        let onError: (() => void) | undefined;
        let onExit: (() => void) | undefined;

        const waits: Promise<void>[] = [
          new Promise<void>((resolve) => {
            onError = resolve;
            handle.once('error', onError);
          }),
          new Promise<void>((resolve) => {
            onExit = resolve;
            handle.once('exit', onExit);
          }),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, waitTimeout);
          }),
        ];

        // Idle and `wait_for` need to see the output as it is written, so
        // they poll the files' sizes; a plain wait does not, and stays a race.
        if ((idleTimeout && idleTimeout < waitTimeout) || waitFor) {
          waits.push(
            new Promise<void>((resolve) => {
              let lastStdout = fileSize(stdoutFile.path);
              let lastStderr = fileSize(stderrFile.path);
              let lastGrowthAt = Date.now();
              // `wait_for` looks at output newer than the cursor (or than
              // this call), so a line the caller already saw cannot end it.
              let scannedStdout = startCursor?.stdout ?? lastStdout;
              let scannedStderr = startCursor?.stderr ?? lastStderr;
              let carry = '';

              const scan = (filePath: string, from: number, to: number): boolean => {
                if (!waitFor || to <= from) return false;
                const text = carry + readOutputRange(filePath, from, to, WAIT_FOR_SCAN_MAX_BYTES);
                carry = text.slice(-WAIT_FOR_CARRY_CHARS);
                return waitFor.test(text);
              };

              const check = () => {
                const stdoutSize = fileSize(stdoutFile.path);
                const stderrSize = fileSize(stderrFile.path);
                const now = Date.now();

                if (stdoutSize !== lastStdout || stderrSize !== lastStderr) {
                  lastStdout = stdoutSize;
                  lastStderr = stderrSize;
                  lastGrowthAt = now;
                }

                if (
                  scan(stdoutFile.path, scannedStdout, stdoutSize) ||
                  scan(stderrFile.path, scannedStderr, stderrSize)
                ) {
                  matched = true;
                  resolve();
                  return;
                }
                scannedStdout = Math.max(scannedStdout, stdoutSize);
                scannedStderr = Math.max(scannedStderr, stderrSize);

                if (idleTimeout && now - lastGrowthAt >= idleTimeout) {
                  idle = true;
                  resolve();
                }
              };

              check();
              if (!matched) poller = setInterval(check, OUTPUT_POLL_INTERVAL_MS);
            }),
          );
        }

        try {
          await Promise.race(waits);
        } finally {
          if (timer) clearTimeout(timer);
          if (poller) clearInterval(poller);
          if (onError) handle.off('error', onError);
          if (onExit) handle.off('exit', onExit);
        }
      }
    }

    exitCode = handle.exitCode ?? shellProcess.exitCode;
    if (exitCode !== null) {
      shellProcess.endedAt ??= Date.now();
      await shellProcess.closed;
    }

    const stdoutFileInfo = this.getOutputFileInfo(stdoutFile);
    const stderrFileInfo = this.getOutputFileInfo(stderrFile);
    // Past the end means the cursor is not from this file; read it whole.
    const stdoutStart =
      startCursor && startCursor.stdout <= stdoutFileInfo.size ? startCursor.stdout : 0;
    const stderrStart =
      startCursor && startCursor.stderr <= stderrFileInfo.size ? startCursor.stderr : 0;
    const previewBytes = allocateOutputPreviewBytes(
      stdoutFileInfo.size - stdoutStart,
      stderrFileInfo.size - stderrStart,
    );
    const stdoutPreview = buildOutputPreview(
      stdoutFile.path,
      headRatio,
      previewBytes.stdout,
      stdoutStart,
    );
    const stderrPreview = buildOutputPreview(
      stderrFile.path,
      headRatio,
      previewBytes.stderr,
      stderrStart,
    );
    let stdout = stdoutPreview.content;
    // PowerShell serializes non-stdout streams as CLIXML when stderr is
    // redirected — decode the blocks back into readable messages.
    let stderr = decodeClixml(stderrPreview.content);

    if (filter) {
      try {
        const regex = new RegExp(filter, 'm');
        stdout = stdout
          .split('\n')
          .filter((line) => regex.test(line))
          .join('\n');
        stderr = stderr
          .split('\n')
          .filter((line) => regex.test(line))
          .join('\n');
      } catch {
        // Invalid filter regex, use unfiltered output
      }
    }

    const startedAt = shellProcess.startedAt ?? Date.now();
    const durationMs = Math.max(0, (shellProcess.endedAt ?? Date.now()) - startedAt);

    // Liveness is reported, not inferred. A missing `exit_code` does not mean
    // "still working": a signal-terminated child (`kill` on POSIX) exits
    // without one, and so does a child that failed to spawn. Leaving the caller
    // to guess from `exit_code` alone is how a killed session gets described as
    // still running.
    const signal = handle.signalCode ?? undefined;
    const running = exitCode === null && !signal && !shellProcess.spawnError;

    return {
      cursor: formatOutputCursor(stdoutPreview.size, stderrPreview.size),
      duration_ms: durationMs,
      error: shellProcess.spawnError?.message,
      // Ternaries, not `&&`: both flags are set inside the wait's callbacks,
      // which TypeScript's narrowing does not see.
      ...(running && idle ? { idle: true } : {}),
      ...(running && matched ? { matched: true } : {}),
      exit_code: shellProcess.spawnError ? undefined : (exitCode ?? undefined),
      running,
      signal,
      output: stdout + stderr,
      output_files: {
        stderr: {
          path: stderrFile.path,
          size: stderrPreview.size,
          truncated: stderrPreview.truncated,
        },
        stdout: {
          path: stdoutFile.path,
          size: stdoutPreview.size,
          truncated: stdoutPreview.truncated,
        },
      },
      stderr,
      stdout,
      success: !shellProcess.spawnError,
    };
  }

  kill(shell_id: string): KillCommandResult {
    const shellProcess = this.processes.get(shell_id);
    if (!shellProcess) {
      return { error: shellNotFoundError(shell_id), success: false };
    }

    try {
      (shellProcess.backend ?? this.backend).kill(shell_id);
      // Keep the registry entry: getCommandOutput after a kill must still be
      // able to return the output produced before termination, exactly like a
      // naturally-exited command. Output fds are closed by the 'close' handler
      // registered in register(); the entry itself lives until cleanupAll().
      return { success: true };
    } catch (error) {
      return { error: (error as Error).message, success: false };
    }
  }

  cleanupAll(): void {
    for (const [id, sp] of this.processes) {
      const backend = sp.backend ?? this.backend;
      try {
        backend.kill(id);
      } catch {
        // Ignore
      }
      backend.release?.(id);
      this.closeOutputFiles(sp.outputFiles);
      this.processes.delete(id);
    }
  }

  closeOutputFiles(outputFiles: ShellOutputFiles): void {
    for (const outputFile of [outputFiles.stdout, outputFiles.stderr]) {
      if (outputFile.fdClosed) continue;
      outputFile.fdClosed = true;
      try {
        fs.closeSync(outputFile.fd);
      } catch {
        // Ignore repeated close attempts.
      }
    }
  }

  private getOutputFileInfo(
    outputFile: ShellOutputFile,
  ): NonNullable<GetCommandOutputResult['output_files']>['stdout'] {
    let size = 0;
    try {
      size = fs.statSync(outputFile.path).size;
    } catch {
      // Keep the metadata shape stable even if the file was removed externally.
    }

    return {
      path: outputFile.path,
      size,
      truncated: false,
    };
  }
}

// Keep the inline preview under the model-facing budget while preserving both
// streams when stdout and stderr are both present.
const allocateOutputPreviewBytes = (
  stdoutSize: number,
  stderrSize: number,
): { stderr: number; stdout: number } => {
  if (stdoutSize + stderrSize <= OUTPUT_PREVIEW_TOTAL_MAX_BYTES) {
    return { stderr: stderrSize, stdout: stdoutSize };
  }

  if (stdoutSize <= 0) {
    return { stderr: Math.min(stderrSize, OUTPUT_PREVIEW_STREAM_MAX_BYTES), stdout: 0 };
  }

  if (stderrSize <= 0) {
    return { stderr: 0, stdout: Math.min(stdoutSize, OUTPUT_PREVIEW_STREAM_MAX_BYTES) };
  }

  const stdoutIsPrimary = stdoutSize >= stderrSize;
  const primarySize = stdoutIsPrimary ? stdoutSize : stderrSize;
  const secondarySize = stdoutIsPrimary ? stderrSize : stdoutSize;
  const secondaryBudget = Math.min(secondarySize, OUTPUT_PREVIEW_SECONDARY_MIN_BYTES);
  const primaryBudget = Math.min(
    primarySize,
    OUTPUT_PREVIEW_STREAM_MAX_BYTES,
    OUTPUT_PREVIEW_TOTAL_MAX_BYTES - secondaryBudget,
  );

  return stdoutIsPrimary
    ? { stderr: secondaryBudget, stdout: primaryBudget }
    : { stderr: primaryBudget, stdout: secondaryBudget };
};
