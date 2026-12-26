import type { StreamChunkData } from '@lobechat/agent-gateway-client';
import { isSequencedSnapshot } from '@lobechat/heterogeneous-agents/textSnapshot';

import type { StreamRetryMetadata } from '@/store/chat/slices/operation/types';

/**
 * Whether a handler may render the plain deltas it receives.
 *
 * A native server run streams its reply as plain deltas, each meaningful only
 * on top of everything since the step's `stream_start`. A handler created for a
 * run that is already streaming (a reconnect after a reload, a topic switch, or
 * a marker re-read) starts with empty accumulators on the run marker's message,
 * which for a native run stays the FIRST step's message for the whole run.
 * When the gateway's replay no longer reaches back to the current step's
 * `stream_start` (the op DO keeps a bounded in-memory buffer that hibernation
 * wipes), its deltas were applied as `'' + delta`: a later step's text replaced
 * the first step's finished reply, or a single-step reply showed with its
 * start missing (lobehub#24202).
 *
 * Until such a handler sees a `stream_start`, plain text / reasoning deltas and
 * tool-call snapshots are held back and the persisted rows are read once
 * instead; the next `stream_start`, step snapshot or terminal frame brings the
 * text back. `replace` / `splice` snapshots carry their own base and pass.
 */
export const createStreamBaseGuard = (awaitStreamStart = false) => {
  let known = !awaitStreamStart;
  let refetched = false;

  return {
    /** The handler holds this step's base: a `stream_start` opened it. */
    get known() {
      return known;
    },
    /** Whether this chunk must not be rendered on the current accumulators. */
    blocks: (data: StreamChunkData): boolean => {
      if (known) return false;
      if (data.chunkType === 'tools_calling') return true;
      return (
        (data.chunkType === 'text' || data.chunkType === 'reasoning') && !isSequencedSnapshot(data)
      );
    },
    open: () => {
      known = true;
      refetched = false;
    },
    /**
     * Whether a held-back chunk should read the persisted rows: once per gap,
     * and again for a chunk announcing persisted pending tool messages.
     */
    takeRefetch: (data: StreamChunkData): boolean => {
      if ((data as { toolMessageIds?: unknown }).toolMessageIds) return true;
      if (refetched) return false;
      refetched = true;
      return true;
    },
  };
};

/** The operation metadata a `stream_retry` sets, as the other transports record it. */
export const toStreamRetryMetadata = (data: unknown): StreamRetryMetadata => {
  const retry = (data ?? {}) as {
    attempt?: number;
    delayMs?: number;
    errorType?: string;
    maxAttempts?: number;
  };
  return {
    attempt: retry.attempt,
    delayMs: retry.delayMs,
    error: retry.errorType,
    maxAttempts: retry.maxAttempts,
  };
};
