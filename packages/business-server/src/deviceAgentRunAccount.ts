import type { RunAccountSkipReason } from '@lobechat/types';

import type { ManagedDeviceScope } from './managedDevice';

/** An agent's runs on one device, asked on each dispatch there. */
export interface DeviceAgentRunAccountDefaultRequest extends ManagedDeviceScope {
  agentId: string;
  /** The heterogeneous agent type, e.g. `claude-code`. */
  agentType: string;
  /** `devices.deviceId` the run is dispatched to. */
  deviceId: string;
}

/**
 * The deployment-supplied account an agent's runs on a device default to, so
 * a topic's first run there can record it (`ChatTopicMetadata.heteroRunAccount`).
 * `null` defaults to the device's own login (an agent with no default of its
 * own), and a choice the topic already holds is used. `undefined` means the
 * deployment supplies no account to this run at all (another device kind or
 * agent type): the topic is not read or written, and a choice it holds does
 * not apply. The open-source build supplies none.
 */
export const resolveDeviceAgentRunAccountDefault = async (
  _request: DeviceAgentRunAccountDefaultRequest,
): Promise<string | null | undefined> => undefined;

export interface DeviceAgentRunAccountDescription {
  issue?: RunAccountSkipReason;
  providerAccountId?: string;
}

export const describeDeviceAgentRunAccount = async (
  _request: ManagedDeviceScope & { accountId: string },
): Promise<DeviceAgentRunAccountDescription | undefined> => undefined;
