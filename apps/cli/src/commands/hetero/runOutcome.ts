import type { HeteroRunResult } from '../../utils/HeteroTraceRecorder';

/**
 * Whether a stream event is the agent ending its own turn as interrupted.
 *
 * Claude Code reports a user rejecting a tool approval ("reject and interrupt")
 * with a result line carrying `is_error: true` + `terminal_reason:
 * 'aborted_tools'` and then exits 1 (2.1.332); the adapter maps it to an
 * `agent_runtime_end` with `reason: 'interrupted'` and `kind: 'aborted'` instead of an
 * `error`.
 *
 * `reason: 'interrupted'` alone is not enough: Codex ends a turn lost to an app-server
 * transport crash with a bare interrupted end and exits 1 on purpose, so that run must
 * still fail. Only the adapter's explicit `kind: 'aborted'` marks a deliberate stop.
 */
export const isSelfInterruptedEnd = (event: { data?: unknown; type: string }): boolean => {
  if (event.type !== 'agent_runtime_end') return false;
  const data = event.data as { kind?: unknown; reason?: unknown } | undefined;
  return data?.reason === 'interrupted' && data.kind === 'aborted';
};

export interface RunOutcomeInput {
  cancelled: boolean;
  code: number | null;
  credentialStopped: boolean;
  /** The last `agent_runtime_end` the stream emitted was `isSelfInterruptedEnd`. */
  endedInterrupted: boolean;
  ingestError: boolean;
  sawTerminalError: boolean;
  signal: NodeJS.Signals | null;
}

export interface RunOutcome {
  /** The run succeeded: nothing failed and the process exited cleanly. */
  exitedClean: boolean;
  result: HeteroRunResult;
  /** The agent stopped its own turn; neither a delivery nor a failure. */
  selfInterrupted: boolean;
}

/** Derive a finished run's terminal result from its stream and process exit. */
export const resolveRunOutcome = (input: RunOutcomeInput): RunOutcome => {
  const { cancelled, code, signal } = input;
  // CC relays API/rate-limit errors as an in-stream terminal `error` event but
  // still exits 0, so the exit code alone would report `success`. Treat any
  // pushed terminal error as a failed run so the topic/task is marked failed.
  const nothingFailed =
    !cancelled && !input.ingestError && !input.credentialStopped && !input.sawTerminalError;
  const exitedClean = nothingFailed && (code === 0 || signal === 'SIGTERM');
  // The agent stopped its own turn (Claude Code exits 1 after the user rejects
  // a tool approval) and the stream already ended it as interrupted. Not a
  // failure, and not `cancelled` either: nobody stopped this run from LobeHub,
  // so no other terminal callback will settle the operation. A crash after
  // the interrupted end still surfaces as a terminal error or a signal. Exit 0
  // keeps its existing `success` meaning.
  const selfInterrupted = nothingFailed && input.endedInterrupted && signal === null && code === 1;

  const result: HeteroRunResult = cancelled
    ? 'cancelled'
    : exitedClean
      ? 'success'
      : selfInterrupted
        ? 'interrupted'
        : 'error';
  return { exitedClean, result, selfInterrupted };
};
