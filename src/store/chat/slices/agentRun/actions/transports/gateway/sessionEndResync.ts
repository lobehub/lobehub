import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

/** Why a subscription asked its handler to re-read the conversation from the DB. */
export type SessionEndResyncReason = 'resume_gap' | 'session_complete' | 'silent_end';

/**
 * DB resyncs for one gateway subscription whose stream can no longer be trusted
 * to carry the run's final messages.
 *
 * A resync rides the `notify_update` path instead of a second refetch routine:
 * the synthetic event goes through the same buffer → router → handler chain, so
 * it lands in the handler's sequential queue after the events already delivered
 * and under its snapshot-generation guard. A resync already queued with no agent
 * event since covers the next one (a gapped resume that ends right away reads
 * once).
 *
 * The three cases:
 * - `resume_gap`: the mux hub could not replay every missed event (its per-op
 *   buffer was trimmed), so the DB is the only complete record.
 * - `silent_end`: the subscription ended and the server confirmed the run is
 *   over, but its terminal frame never arrived.
 * - `session_complete`: the session ended without this op's terminal frame (a
 *   terminal resume status after a reconnect, a raw `session_complete`, a
 *   terminal hub `status_change`). The terminal frame is what makes the handler
 *   apply the run's final messages; the terminal-missing completion only closes
 *   the op and settles the topic. Text snapshots missed while the socket was
 *   away (a hetero run streams them as `splice`s, dropped on a gap) otherwise
 *   stayed on screen as a truncated answer next to the finished run until a
 *   reload.
 */
export const createSessionEndResync = (
  operationId: string,
  push: (event: AgentStreamEvent) => void,
) => {
  let queued = false;

  const queue = (reason: SessionEndResyncReason): void => {
    if (queued) return;
    queued = true;
    push({
      data: { reason },
      operationId,
      stepIndex: 0,
      timestamp: Date.now(),
      type: 'notify_update',
    });
  };

  return {
    /** An agent event was delivered: a later resync must read again. */
    observeEvent: (): void => {
      queued = false;
    },
    /**
     * A session completed. Resync unless this op's terminal frame (which
     * settles the messages itself) arrived or the session already completed.
     */
    onSessionComplete: (state: { sessionCompleted: boolean; terminalReceived: boolean }): void => {
      if (!state.terminalReceived && !state.sessionCompleted) queue('session_complete');
    },
    queue,
  };
};
