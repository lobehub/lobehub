import type { DevicePoolListItem, DevicePoolStatus } from '@lobechat/types';

import { defineReplica } from '@/libs/replica';

/** The device pool list is one entry for the whole scope. */
export const DEVICE_POOLS_KEY = 'all';

/** The scope's device pools with their members and bound agents, one entry (`DEVICE_POOLS_KEY`). */
export const devicePoolsResource = defineReplica<string, DevicePoolListItem[]>({
  key: (key) => key,
  name: 'devicePools',
  storage: 'indexedDB',
  version: 1,
});

/**
 * Every pool's scheduling view (presence, load and order of its devices) keyed
 * by pool id, one entry (`DEVICE_POOLS_KEY`) read in one request. It moves with
 * every run and connection, so it is never persisted.
 */
export const devicePoolStatusResource = defineReplica<string, Record<string, DevicePoolStatus>>({
  key: (key) => key,
  name: 'devicePoolStatus',
  storage: 'memory',
  version: 1,
});
