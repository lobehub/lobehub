/**
 * Decides whether a column-only automation write must seed a heartbeat tick
 * (#25192).
 *
 * Heartbeat ticks are one-shot delayed messages: `updateStatus` seeds the
 * first one when a task enters `scheduled` from another status, and the
 * lifecycle re-arms after each run. Switching an already-idle `scheduled`
 * task from `schedule` to `heartbeat` (or enabling a positive interval on
 * one) passes through neither path — the status is `scheduled` before and
 * after — so nothing ever arms the next tick and the task sits in
 * `scheduled` forever.
 *
 * Returns the interval to arm with when the write makes an idle scheduled
 * task heartbeat-live for the first time, otherwise `null`. A task that was
 * already heartbeat-live keeps its pending tick (re-arming would replace it
 * on every unrelated automation edit), and a task in any other status is
 * seeded by the status transition that later moves it to `scheduled`.
 */
export const heartbeatIntervalToArmOnColumnWrite = (
  current: {
    archivedAt?: Date | string | null;
    automationMode: string | null;
    heartbeatInterval?: number | null;
    status: string;
  },
  patch: {
    automationMode?: string | null;
    heartbeatInterval?: number | null;
  },
  /**
   * Status the same request will move the task to after this column write
   * (the router strips `status` from the patch and applies it via
   * `updateStatus` afterwards). A combined switch-and-pause must not arm:
   * the tick would fire for a task the user explicitly paused.
   */
  finalStatus?: string,
): number | null => {
  if (current.archivedAt || current.status !== 'scheduled') return null;
  if (finalStatus !== undefined && finalStatus !== 'scheduled') return null;

  // Only `undefined` means "not part of this patch"; an explicit `null`
  // clears the field and must not fall back to the locked row's old value.
  const automationMode =
    patch.automationMode !== undefined ? patch.automationMode : current.automationMode;
  const heartbeatInterval =
    patch.heartbeatInterval !== undefined ? patch.heartbeatInterval : current.heartbeatInterval;

  if (automationMode !== 'heartbeat' || !heartbeatInterval || heartbeatInterval <= 0) return null;

  const wasHeartbeatLive =
    current.automationMode === 'heartbeat' &&
    !!current.heartbeatInterval &&
    current.heartbeatInterval > 0;
  if (wasHeartbeatLive) return null;

  return heartbeatInterval;
};
