import { memo } from 'react';

import type { QuotaAccount } from '@/store/agentQuota';

export interface SubscriptionAccountPoolsProps {
  /** The scope's subscription accounts, which the pools are built from. */
  accounts: QuotaAccount[];
}

/**
 * The Pools tab of the Subscription Accounts page. Nothing in the open-source build, which has
 * no pools.
 */
const SubscriptionAccountPools = memo<SubscriptionAccountPoolsProps>(() => null);

SubscriptionAccountPools.displayName = 'SubscriptionAccountPools';

export default SubscriptionAccountPools;
