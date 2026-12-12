export interface SubscriptionAccountPools {
  /** Account ids in the pool `poolId`; `undefined` for no filter or a pool that is gone. */
  accountIdsOf: (poolId?: string) => Set<string> | undefined;
  /** Pools are open in this scope: the page shows a Pools tab. */
  enabled: boolean;
  /** The scope's pools, for the account list's pool filter. */
  pools: { id: string; name: string }[];
  /** Pools exist, or the caller may create one: the Pools tab has something to offer. */
  reachable: boolean;
}

const NONE: SubscriptionAccountPools = {
  accountIdsOf: () => undefined,
  enabled: false,
  pools: [],
  reachable: false,
};

/**
 * The scope's subscription account pools as the Subscription Accounts page uses them. The
 * open-source build has no pools.
 */
export const useSubscriptionAccountPools = (): SubscriptionAccountPools => NONE;
