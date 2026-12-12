import { memo } from 'react';

export interface AccountPoolQuotaMenuProps {
  agentId: string;
  /** The account pool the agent's runs are placed by. */
  poolId: string;
  /** The agent's heterogeneous provider type, e.g. `claude-code`. */
  providerType: string;
}

/**
 * The composer quota chip of an agent whose runs a subscription account pool places, in place
 * of the per-device quota menu. Nothing in the open-source build, which has no pools.
 */
const AccountPoolQuotaMenu = memo<AccountPoolQuotaMenuProps>(() => null);

AccountPoolQuotaMenu.displayName = 'AccountPoolQuotaMenu';

export default AccountPoolQuotaMenu;
