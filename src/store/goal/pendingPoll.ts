export const PENDING_ACTIVE_POLL_INTERVAL = 30_000;
export const PENDING_IDLE_POLL_INTERVAL = 3 * 60_000;

interface PendingIsland {
  decisions: unknown[];
  signOffs: unknown[];
}

export const getPendingClarificationsPollInterval = (data: unknown[] | undefined) =>
  data?.length ? PENDING_ACTIVE_POLL_INTERVAL : PENDING_IDLE_POLL_INTERVAL;

export const getPendingIslandPollInterval = (data: PendingIsland | undefined) =>
  data && (data.decisions.length > 0 || data.signOffs.length > 0)
    ? PENDING_ACTIVE_POLL_INTERVAL
    : PENDING_IDLE_POLL_INTERVAL;
