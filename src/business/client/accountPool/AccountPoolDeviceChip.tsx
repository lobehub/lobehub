import { memo } from 'react';

import { type DeviceSwitcherPlacement } from '@/features/ChatInput/ControlBar/deviceSwitcherPlacement';

export interface AccountPoolDeviceChipProps {
  agentId: string;
  placement?: DeviceSwitcherPlacement;
}

/**
 * The composer's device control for an agent whose runs a subscription account pool places: the
 * pool picks the device per run, so it stands where the device picker would. Nothing in the
 * open-source build, which has no pools.
 */
const AccountPoolDeviceChip = memo<AccountPoolDeviceChipProps>(() => null);

AccountPoolDeviceChip.displayName = 'AccountPoolDeviceChip';

export default AccountPoolDeviceChip;
