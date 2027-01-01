import type { ChildProcess } from 'node:child_process';
import type { Writable } from 'node:stream';

import { ClaudeCodeAdapter } from '@lobechat/heterogeneous-agents';
import type {
  AgentStreamEvent,
  TerminalErrorStopGuard,
} from '@lobechat/heterogeneous-agents/spawn';
import {
  ClaudeCodeLiveInput,
  createTerminalErrorStopGuard,
  resolveClaudeCodeLiveRuntimeEnd,
} from '@lobechat/heterogeneous-agents/spawn';

import { killProcessTreeByPid } from '@/utils/heteroCliProcess';

export type LiveCliInput = ClaudeCodeLiveInput;

/*
 * Claude Code spawned on this machine keeps its stdin open, like under
 * `lh hetero exec`, so follow-up messages can be steered into the live
 * session. The run ends once at process exit, by the rule shared with `lh`.
 */

/**
 * Write the prompt to the CLI's stdin. With `live`, stdin stays open for as
 * long as the session can still use input (`ClaudeCodeLiveInput`); otherwise
 * it is closed after the prompt.
 */
export const writeCliPrompt = (
  stdin: Writable,
  payload: string,
  live: boolean,
): LiveCliInput | undefined => {
  if (!live) {
    stdin.write(payload, () => {
      stdin.end();
    });
    return;
  }

  const input = new ClaudeCodeLiveInput(stdin);
  input.send(payload);
  return input;
};

/**
 * A live session can run more turns after its first `result` (the one a
 * background task's completion wakes, or the one answering a steer), so the
 * runtime ends once, at process exit.
 */
export const createLiveCliAdapter = () =>
  new ClaudeCodeAdapter({
    runtimeEndStrategy: 'on-transport-close',
    signalBackgroundTaskCompletion: true,
  });

/**
 * The runtime end a live session reports at a process exit the host did not
 * cause, by the rule `lh hetero exec` uses. Empty when the run does not end
 * here (a crash, an error the run already reported, no finished turn).
 */
export const endLiveCliRun = (
  pipeline: { completeRuntime: (data: Record<string, unknown>) => AgentStreamEvent[] },
  input: LiveCliInput | undefined,
  exit: { code: number | null; sawError: boolean; signal: NodeJS.Signals | null },
): AgentStreamEvent[] => {
  const end = resolveClaudeCodeLiveRuntimeEnd(input?.lastTurn, { ...exit, killedByHost: false });
  return end ? pipeline.completeRuntime(end) : [];
};

/**
 * Terminate a local CLI process if it lingers after emitting a terminal `error`
 * event (e.g. Claude Code hitting quota while a background shell task keeps the
 * process alive with `keep_alive` frames).
 */
export const createLiveCliTerminalErrorGuard = ({
  isCancelled,
  killProcessTree,
  logger,
  proc,
  sessionId,
}: {
  isCancelled: () => boolean;
  killProcessTree: (proc: ChildProcess, signal: NodeJS.Signals) => void;
  logger: { info: (...args: any[]) => void; warn: (...args: any[]) => void };
  proc: ChildProcess;
  sessionId: string;
}): TerminalErrorStopGuard => {
  let exited = false;
  let stdoutDone = !proc.stdout || proc.stdout.readableEnded || proc.stdout.destroyed;
  let stderrDone = !proc.stderr || proc.stderr.readableEnded || proc.stderr.destroyed;
  const isDrained = () => exited && stdoutDone && stderrDone;

  const guard = createTerminalErrorStopGuard({
    isDone: () => isDrained() || isCancelled(),
    onSignal: (signal, graceMs) => {
      if (signal === 'SIGTERM') {
        logger.info('Agent did not exit after terminal error; sending SIGTERM:', {
          sessionId,
          stopGraceMs: graceMs,
        });
      } else {
        logger.warn('Agent did not exit after SIGTERM; escalating to SIGKILL:', {
          killGraceMs: graceMs,
          sessionId,
        });
      }
    },
    signal: (sig) => {
      if (sig === 'SIGKILL' && proc.pid) {
        killProcessTreeByPid(proc.pid, 'SIGKILL');
        return;
      }
      killProcessTree(proc, sig);
    },
  });

  const clearIfDrained = () => {
    if (isDrained()) guard.clear();
  };
  const markStdoutDone = () => {
    stdoutDone = true;
    clearIfDrained();
  };
  const markStderrDone = () => {
    stderrDone = true;
    clearIfDrained();
  };

  // Keep escalation armed until both the leader exits and stdio drains, so a
  // descendant still holding inherited stdout/stderr after SIGTERM gets SIGKILL.
  proc.once('exit', () => {
    exited = true;
    clearIfDrained();
  });
  proc.stdout?.once('end', markStdoutDone);
  proc.stdout?.once('close', markStdoutDone);
  proc.stdout?.once('error', markStdoutDone);
  proc.stderr?.once('end', markStderrDone);
  proc.stderr?.once('close', markStderrDone);
  proc.stderr?.once('error', markStderrDone);

  return guard;
};
