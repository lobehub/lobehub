import type { ManagedDeviceScope } from './managedDevice';

/**
 * Whether the deployment hands this agent's runs on a device its own credential (a coding plan),
 * so the person needs no login of their own there. Asked to explain the device's state, not on
 * dispatch: it must have no side effects. The open-source build supplies none.
 */
export const isDeviceAgentCoveredByPlan = async (
  _request: ManagedDeviceScope & {
    agentId: string;
    agentType: string;
    /** `devices.deviceId` */
    deviceId: string;
  },
): Promise<boolean> => false;
