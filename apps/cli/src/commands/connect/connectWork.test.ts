import { describe, expect, it, vi } from 'vitest';

import { createWork, isManagedDeviceBusy } from './connectWork';

vi.mock('../../daemon/taskRegistry', () => ({ listTasks: () => [] }));
vi.mock('../../tools/heteroTask', () => ({ getUndeliveredTaskCount: () => 0 }));
vi.mock('../../tools/shell', () => ({ getActiveShellCount: () => 0 }));

const terminals = { getActiveSessionCount: () => 0, liveCount: 0 };

describe('createWork', () => {
  it.each(['main', 'other'])('is busy with a tunnel of the %s connection only', (busy) => {
    const main = { activeTunnelCount: 0 };
    const other = { activeTunnelCount: 0 };
    // Opened after the queue was made, like a share or its Go gateway connection.
    const connections: { client: typeof other }[] = [];
    const work = createWork({ client: main, shares: () => connections, terminals });
    connections.push({ client: other });
    expect(isManagedDeviceBusy({ terminals, work })).toBe(false);

    (busy === 'main' ? main : other).activeTunnelCount = 1;
    expect(work.count('tunnel')).toBe(1);
    expect(isManagedDeviceBusy({ terminals, work })).toBe(true);
    expect(work.tryClose()).toBe(false);
  });
});
