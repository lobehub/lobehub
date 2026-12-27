// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createStepObservation } from '@/server/utils/agentLoopObservation';
import { runWithInvocationDeadline } from '@/server/utils/invocationDeadline';

import { OPERATION_LEASE_STALE_MS } from '../../operationLease';
import { STEP_LOCK_TTL_SECONDS } from '../constants';
import { type OperationControlDeps, startStepLockHeartbeat } from '../operationControl';

const OPERATION_ID = 'op-heartbeat';
const OWNER = 'owner-1';
const MINUTE = 60_000;
const INVOCATION_MS = 30 * MINUTE;

/**
 * The two stores a live step reports to, reduced to the timestamps their
 * readers act on: the lock's expiry (a redelivery claims past it) and the
 * lease (the reaper redrives a row whose lease is older than the window).
 */
const createLiveness = () => {
  const store = { leaseAt: Date.now(), lockExpiresAt: Date.now() + STEP_LOCK_TTL_SECONDS * 1000 };
  const refreshStepLock = vi.fn(async () => {
    if (Date.now() >= store.lockExpiresAt) return false;
    store.lockExpiresAt = Date.now() + STEP_LOCK_TTL_SECONDS * 1000;
    return true;
  });
  const touchRunning = vi.fn(async (): Promise<boolean> => {
    store.leaseAt = Date.now();
    return true;
  });

  return {
    deps: {
      agentOperationModel: { touchRunning },
      coordinator: { refreshStepLock },
    } as unknown as OperationControlDeps,
    leaseIsStale: () => Date.now() - store.leaseAt >= OPERATION_LEASE_STALE_MS,
    lockIsFree: () => Date.now() >= store.lockExpiresAt,
    refreshStepLock,
    touchRunning,
  };
};

describe('startStepLockHeartbeat', () => {
  let stop: (() => void) | undefined;
  let warn: ReturnType<typeof vi.spyOn>;

  const loggedEvents = (event: string) =>
    (warn.mock.calls as unknown[][])
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((line) => line.event === event);

  beforeEach(() => {
    vi.useFakeTimers();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('gives up a step that hangs past its invocation, so the reaper can redrive it', async () => {
    const liveness = createLiveness();
    // The step body never settles: nothing calls `stop`.
    await runWithInvocationDeadline(Date.now() + INVOCATION_MS, async () => {
      stop = startStepLockHeartbeat(liveness.deps, OPERATION_ID, 7, OWNER);
    });

    await vi.advanceTimersByTimeAsync(INVOCATION_MS - MINUTE);
    // Within its budget a slow step keeps both, however quiet it is.
    expect(liveness.lockIsFree()).toBe(false);
    expect(liveness.leaseIsStale()).toBe(false);

    await vi.advanceTimersByTimeAsync(MINUTE + OPERATION_LEASE_STALE_MS);
    expect(liveness.lockIsFree()).toBe(true);
    expect(liveness.leaseIsStale()).toBe(true);
    expect(loggedEvents('agent.step_liveness_released')).toEqual([
      expect.objectContaining({
        operationId: OPERATION_ID,
        reason: 'invocation-deadline',
        stepIndex: 7,
      }),
    ]);
  });

  it('keeps renewing without a deadline when no host declared one', async () => {
    const liveness = createLiveness();
    stop = startStepLockHeartbeat(liveness.deps, OPERATION_ID, 7, OWNER);

    await vi.advanceTimersByTimeAsync(2 * INVOCATION_MS);

    expect(liveness.lockIsFree()).toBe(false);
    expect(liveness.leaseIsStale()).toBe(false);
  });

  it('stops refreshing the lease once the lock belongs to someone else', async () => {
    const liveness = createLiveness();
    stop = startStepLockHeartbeat(liveness.deps, OPERATION_ID, 7, OWNER);
    liveness.refreshStepLock.mockResolvedValue(false);

    await vi.advanceTimersByTimeAsync(OPERATION_LEASE_STALE_MS + MINUTE);

    expect(liveness.touchRunning).not.toHaveBeenCalled();
    expect(liveness.leaseIsStale()).toBe(true);
  });

  it('refreshes the lease on the next beat after a lock refresh that failed once', async () => {
    const liveness = createLiveness();
    stop = startStepLockHeartbeat(liveness.deps, OPERATION_ID, 7, OWNER);

    await vi.advanceTimersByTimeAsync(MINUTE);
    liveness.refreshStepLock.mockResolvedValueOnce(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(liveness.touchRunning).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(liveness.touchRunning).toHaveBeenCalledTimes(1);
  });

  it('lets the lock go when the lease can no longer be refreshed', async () => {
    const liveness = createLiveness();
    // A connection that died silently: the query neither answers nor fails.
    liveness.touchRunning.mockReturnValue(new Promise<boolean>(() => {}));
    stop = startStepLockHeartbeat(liveness.deps, OPERATION_ID, 7, OWNER);

    await vi.advanceTimersByTimeAsync(OPERATION_LEASE_STALE_MS - MINUTE);
    expect(liveness.lockIsFree()).toBe(false);

    // The reaper redrives from here on; the delivery has to find the lock free.
    await vi.advanceTimersByTimeAsync(MINUTE + STEP_LOCK_TTL_SECONDS * 1000);
    expect(liveness.leaseIsStale()).toBe(true);
    expect(liveness.lockIsFree()).toBe(true);
    expect(loggedEvents('agent.step_liveness_released')).toEqual([
      expect.objectContaining({ reason: 'lease-unconfirmed' }),
    ]);
  });

  it('keeps the lock when the row answers that it no longer runs', async () => {
    const liveness = createLiveness();
    liveness.touchRunning.mockResolvedValue(false);
    stop = startStepLockHeartbeat(liveness.deps, OPERATION_ID, 7, OWNER);

    await vi.advanceTimersByTimeAsync(3 * OPERATION_LEASE_STALE_MS);

    expect(liveness.lockIsFree()).toBe(false);
  });

  it('names the phase a step is still in while it runs, not only once it ends', async () => {
    const liveness = createLiveness();
    const step = createStepObservation(OPERATION_ID, 7);
    stop = step.bind('heartbeat', () =>
      startStepLockHeartbeat(liveness.deps, OPERATION_ID, 7, OWNER),
    );
    void step.timer.time('queryMessages', () => new Promise(() => {}));

    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(loggedEvents('agent.step_in_flight')).toEqual([]);

    await vi.advanceTimersByTimeAsync(7 * MINUTE);
    const lines = loggedEvents('agent.step_in_flight');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      operationId: OPERATION_ID,
      phase: 'queryMessages',
      stepIndex: 7,
    });
  });
});
