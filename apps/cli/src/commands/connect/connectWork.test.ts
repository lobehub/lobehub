import { describe, expect, it, vi } from 'vitest';

import { WorkQueue } from '../../daemon/workQueue';
import { isManagedDeviceBusy } from './connectWork';

const createIdleDeps = () => {
  const work = new WorkQueue({
    'agent run': () => 0,
    'shell': () => 0,
    'terminal': () => 0,
    'tunnel': () => 0,
  });
  return {
    client: { activeTunnelCount: 0 },
    terminals: { getActiveSessionCount: vi.fn(() => 0) },
    work,
  };
};

describe('isManagedDeviceBusy', () => {
  it('returns false when no work, tunnel, or active terminal is running', () => {
    expect(isManagedDeviceBusy(createIdleDeps())).toBe(false);
  });

  it.each(['completion report', 'exec session', 'request'] as const)(
    'returns true while a held %s is active and false once released',
    (kind) => {
      const deps = createIdleDeps();
      const release = deps.work.hold(kind);
      expect(isManagedDeviceBusy(deps)).toBe(true);
      release();
      expect(isManagedDeviceBusy(deps)).toBe(false);
    },
  );
});
