/** The timer turns into a countdown for the last stretch of a dictation. */
export const DICTATION_COUNTDOWN_MS = 30_000;

export const formatDictationClock = (ms: number) => {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
};

export const getDictationTimerState = ({
  maxDurationMs,
  now,
  startedAt,
}: {
  maxDurationMs: number;
  now: number;
  startedAt: number;
}) => {
  const elapsedMs = Math.min(maxDurationMs, Math.max(0, now - startedAt));
  const remainingMs = maxDurationMs - elapsedMs;
  return {
    // Floor the elapsed clock so it never runs ahead of the countdown.
    elapsedMs: Math.floor(elapsedMs / 1000) * 1000,
    remainingMs,
    warning: remainingMs <= DICTATION_COUNTDOWN_MS,
  };
};
