/**
 * `live` makes `@/libs/replica` import `@/libs/realtime`, which imports `@/store/user`, whose
 * slices import `@/libs/replica` back. Entering the cycle from the replica side must still leave
 * every export initialized.
 */
import { describe, expect, it } from 'vitest';

import { createReplicaSlice, defineReplica } from './index';

describe('@/libs/replica under the realtime / user-store cycle', () => {
  it('builds a live slice when the replica module is evaluated first', () => {
    const resource = defineReplica<string, number>({
      key: (id) => id,
      name: 'cycleProbe',
      storage: 'memory',
      version: 1,
    });
    const state = { probeMap: {} as Record<string, number>, probeReplica: undefined };
    const slice = createReplicaSlice(resource, {
      fetcher: async () => 1,
      get: () => state as never,
      live: { fallbackMs: 1000, topics: [{ kind: 'user', topic: 'goals' }] },
      set: () => {},
      stateKey: 'probeReplica' as never,
      view: { clear: () => ({}), get: () => undefined, set: () => ({}) } as never,
    });
    expect(typeof slice.useSync).toBe('function');
    expect(typeof slice.revalidate).toBe('function');
  });
});
