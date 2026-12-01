import type { Store } from './action';
import { DEVICE_POOLS_KEY } from './projection';

const pools = (s: Store) => s.devicePoolsMap[DEVICE_POOLS_KEY];

const pool = (poolId?: string | null) => (s: Store) =>
  poolId ? s.devicePoolsMap[DEVICE_POOLS_KEY]?.find((p) => p.id === poolId) : undefined;

const poolStatus = (poolId?: string | null) => (s: Store) =>
  poolId ? s.devicePoolStatusMap[DEVICE_POOLS_KEY]?.[poolId] : undefined;

export const devicePoolSelectors = { pool, pools, poolStatus };
