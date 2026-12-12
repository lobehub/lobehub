import { memo } from 'react';

export interface AccountPoolQuotaPickerProps {
  agentId: string;
  /** The agent's heterogeneous provider type, e.g. `claude-code`. */
  providerType: string;
}

/**
 * A row at the foot of a coding agent's quota panel that binds the agent to a subscription
 * account pool. Nothing in the open-source build, which has no pools.
 */
const AccountPoolQuotaPicker = memo<AccountPoolQuotaPickerProps>(() => null);

AccountPoolQuotaPicker.displayName = 'AccountPoolQuotaPicker';

export default AccountPoolQuotaPicker;
