import { describe, expect, it } from 'vitest';

import {
  getPendingClarificationsPollInterval,
  getPendingIslandPollInterval,
  PENDING_ACTIVE_POLL_INTERVAL,
  PENDING_IDLE_POLL_INTERVAL,
} from './pendingPoll';

describe('pending goal poll intervals', () => {
  it('should poll slowly while nothing waits on the user', () => {
    expect(getPendingClarificationsPollInterval(undefined)).toBe(PENDING_IDLE_POLL_INTERVAL);
    expect(getPendingClarificationsPollInterval([])).toBe(PENDING_IDLE_POLL_INTERVAL);
    expect(getPendingIslandPollInterval(undefined)).toBe(PENDING_IDLE_POLL_INTERVAL);
    expect(getPendingIslandPollInterval({ decisions: [], signOffs: [] })).toBe(
      PENDING_IDLE_POLL_INTERVAL,
    );
  });

  it('should keep the fast cadence while something is pending', () => {
    expect(getPendingClarificationsPollInterval([{ goalId: 'g1' }])).toBe(
      PENDING_ACTIVE_POLL_INTERVAL,
    );
    expect(getPendingIslandPollInterval({ decisions: [{ id: 'd1' }], signOffs: [] })).toBe(
      PENDING_ACTIVE_POLL_INTERVAL,
    );
    expect(getPendingIslandPollInterval({ decisions: [], signOffs: [{ id: 's1' }] })).toBe(
      PENDING_ACTIVE_POLL_INTERVAL,
    );
  });

  it('should poll less often when idle than when active', () => {
    expect(PENDING_IDLE_POLL_INTERVAL).toBeGreaterThan(PENDING_ACTIVE_POLL_INTERVAL);
  });
});
