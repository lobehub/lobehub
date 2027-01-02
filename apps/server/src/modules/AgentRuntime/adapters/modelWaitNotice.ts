import type { ModelWaitChange, ModelWaitStage } from '@lobechat/types';

import { MIN_OUTPUT_CHARS_PER_SECOND } from './modelResponseWatch';

/**
 * Tells the person who waits that a model keeps them waiting, long before
 * `modelResponseWatch.ts` ends the request. It has the same three rules with shorter times, and
 * never touches the request, so it also covers what that file leaves alone: the platform's own
 * provider. Models on a device of the user are out of its scope.
 *
 * Only output counts here. A comment that a provider sends to keep the connection open also keeps
 * the request from being ended, but whoever waits still has no answer.
 *
 * The Go engine has the same rules in `go/internal/agentruntime/engine/modelwait.go`.
 */

export interface ModelWaitLimits {
  firstChunkMs: number;
  idleMs: number;
  /** When the average output speed is looked at for the first time. */
  slowAfterMs: number;
}

export const MODEL_WAIT_LIMITS: ModelWaitLimits = {
  firstChunkMs: 120_000,
  idleMs: 120_000,
  slowAfterMs: 300_000,
};

/**
 * How often everything is looked at again. Also how long output that caught up is left alone
 * before it can be too slow again, so a model at the edge does not make the notice flicker. Output
 * after a silence gets the same time: the silence brought the average down, not its speed.
 */
const LOOK_AGAIN_MS = 60_000;

interface WatchModelWaitInput {
  /** Whether one complete document was asked for. Its silence says nothing. Asked late. */
  isDocument: () => boolean;
  limits?: ModelWaitLimits;
  /** Told of every change, once. The last one after a notice is `resumed` or `ended`. */
  onChange: (change: Pick<ModelWaitChange, 'at' | 'since' | 'state'>) => void;
  /** Characters of output so far, `Infinity` once there is an image. */
  outputSize: () => number;
}

export interface ModelWaitWatch {
  /** The request is over. Nothing is told after this. */
  close: () => void;
  /** There is more output: text, thinking, an image or a tool call. Counted in `outputSize`. */
  wrote: () => void;
}

export const watchModelWait = ({
  isDocument,
  limits = MODEL_WAIT_LIMITS,
  onChange,
  outputSize,
}: WatchModelWaitInput): ModelWaitWatch => {
  const startedAt = Date.now();
  let closed = false;
  let wroteAt: number | undefined;
  let shown: { at: number; since: number; stage: ModelWaitStage } | undefined;
  let slowFrom = startedAt + limits.slowAfterMs;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tell = (now: number, stage?: ModelWaitStage, since = 0) => {
    if (stage === shown?.stage) return;
    // Two changes within a millisecond still have an order.
    const at = Math.max(now, (shown?.at ?? 0) + 1);
    const before = shown;
    shown = stage && { at, since, stage };
    if (before?.stage === 'too_slow') slowFrom = now + LOOK_AGAIN_MS;
    onChange({
      at,
      since: stage ? since : before!.since,
      state: stage ?? (closed ? 'ended' : 'resumed'),
    });
  };

  const look = () => {
    clearTimeout(timer);
    const now = Date.now();
    const silentSince = wroteAt ?? startedAt;
    const silentFrom = isDocument()
      ? Infinity
      : silentSince + (wroteAt === undefined ? limits.firstChunkMs : limits.idleMs);
    const isSilent = now >= silentFrom;
    if (!isSilent && shown && shown.stage !== 'too_slow')
      slowFrom = Math.max(slowFrom, now + LOOK_AGAIN_MS);
    // Before this moment the output so far still is enough.
    const slowSince = Math.max(
      slowFrom,
      startedAt + (outputSize() / MIN_OUTPUT_CHARS_PER_SECOND) * 1000,
    );

    if (isSilent) tell(now, wroteAt === undefined ? 'first_chunk' : 'stream_idle', silentSince);
    else if (now >= slowSince) tell(now, 'too_slow', startedAt);
    else tell(now);

    const next = [silentFrom, slowSince].filter((at) => at > now);
    timer = setTimeout(look, Math.min(LOOK_AGAIN_MS, ...next.map((at) => at - now)));
  };
  look();

  return {
    close: () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      tell(Date.now());
    },
    // A stream can bring very many pieces, so most of them only leave their time.
    wrote: () => {
      if (closed) return;
      wroteAt = Date.now();
      if (shown) look();
    },
  };
};
