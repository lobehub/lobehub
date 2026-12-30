import type { RealtimeTopic } from '@/libs/realtime';
import type { AcceptanceBundle } from '@/services/verify';

/** Acceptance statuses whose round is still moving: verified, planned, repaired. */
export const LIVE_ACCEPTANCE_STATUSES = new Set(['pending', 'planned', 'verifying', 'repairing']);

/**
 * Poll until the aggregate exists AND stops moving.
 *
 * Discovery was the only case handled before, so a task page left open during
 * a goal loop kept rendering whatever state it first saw — "awaiting
 * verification" straight through verifying, delivery and acceptance — until a
 * focus or remount happened to refetch.
 */
const TERMINAL_ACCEPTANCE_STATUSES = new Set(['accepted', 'closed']);

/** Poll cadence of a still-moving acceptance round. */
export const ACCEPTANCE_LIVE_POLL_MS = 5000;

/**
 * Most subjects never get an acceptance, so a missing one is checked once a minute: every open
 * task page reads it around the clock, and a faster check made it one of the busiest polls.
 */
export const ACCEPTANCE_ABSENT_REFRESH_MS = 60_000;

export const getAcceptanceBySubjectRefreshInterval = (acceptance: unknown) => {
  if (!acceptance) return ACCEPTANCE_ABSENT_REFRESH_MS;
  const status = (acceptance as { status?: string }).status;
  return status && TERMINAL_ACCEPTANCE_STATUSES.has(status) ? 0 : ACCEPTANCE_LIVE_POLL_MS;
};

/** A round still verifying or being repaired: its results land without a change notice. */
export const isAcceptanceBundleMoving = (bundle: AcceptanceBundle | null | undefined) => {
  const status = bundle?.acceptance.status;
  const repairState = bundle?.repair?.state;
  return (
    (!!status && LIVE_ACCEPTANCE_STATUSES.has(status)) ||
    repairState === 'starting' ||
    repairState === 'running'
  );
};

/**
 * An acceptance's status changes, from its resource stream. A round's results and evidence land
 * without one, so a moving round keeps its 5s poll even while the stream is up (`liveMs`); the
 * notice is what wakes a settled one (reopened, decided elsewhere) at once.
 */
export const acceptanceSessionTopic = (id: string): RealtimeTopic => ({
  events: ['acceptance.sessionChanged'],
  id,
  kind: 'resource',
  type: 'acceptance',
});
