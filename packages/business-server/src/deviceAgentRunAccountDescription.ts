import type { RunAccountSkipReason } from '@lobechat/types';

import type { ManagedDeviceScope } from './managedDevice';

export interface DeviceAgentRunAccountDescription {
  issue?: RunAccountSkipReason;
  providerAccountId?: string;
}

export const describeDeviceAgentRunAccount = async (
  _request: ManagedDeviceScope & { accountId: string },
): Promise<DeviceAgentRunAccountDescription | undefined> => undefined;
