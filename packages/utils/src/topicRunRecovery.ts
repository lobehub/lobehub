import type { ChatTopicMetadata } from '@lobechat/types';

export const CLIENT_TIMEOUT = 5 * 60_000;
export const LEGACY_PLACEHOLDER_TIMEOUT = 10 * 60_000;
export const FALLBACK_TIMEOUT = 2 * 60 * 60_000;

export const TASK_CALLBACK_RESERVATION_TTL_MS = 5 * 60 * 1000;

/**
 * Whether a turn start currently holds the topic's short start reservation.
 * A writer that changes where the topic runs must respect it as it would a
 * `runningOperation`: the reserving turn may already have resolved its target.
 */
export const hasLiveTaskCallbackReservation = (
  metadata: Pick<ChatTopicMetadata, 'taskCallbackReservation'> | null | undefined,
  now = Date.now(),
): boolean => {
  const reservation = metadata?.taskCallbackReservation;
  if (!reservation) return false;
  const reservedAt = Date.parse(reservation.reservedAt);
  return Number.isFinite(reservedAt) && now - reservedAt < TASK_CALLBACK_RESERVATION_TTL_MS;
};

// The sidebar can skip the request until this deadline. The server must
// still check the current row, operations and messages under the lock.
export const topicRunRecoveryAt = (
  metadata: ChatTopicMetadata | null | undefined,
  updatedAt: number,
): number => {
  const { clientRun, runningOperation } = metadata ?? {};
  const timeout = runningOperation
    ? FALLBACK_TIMEOUT
    : clientRun
      ? CLIENT_TIMEOUT
      : LEGACY_PLACEHOLDER_TIMEOUT;
  const deadline = updatedAt + timeout;
  if (!clientRun) return deadline;

  const lastBeat = Date.parse(clientRun.heartbeatAt);
  return Number.isFinite(lastBeat) ? Math.max(deadline, lastBeat + CLIENT_TIMEOUT) : Infinity;
};
