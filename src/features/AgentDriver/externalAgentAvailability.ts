import { CUSTOM_EXTERNAL_AGENT_TYPE, type ExternalAgentType } from '@lobechat/heterogeneous-agents';

import { deviceService } from '@/services/device';

export interface ExternalAgentAvailability {
  available: boolean;
  reason?: string;
  version?: string;
}

/**
 * Whether an external agent can run on a device now. A built-in one is probed by type; a
 * registered one by looking it up in the device's scan, since only the device knows its command.
 */
export const checkExternalAgentAvailability = async ({
  deviceId,
  externalAgentId,
  type,
}: {
  deviceId: string;
  externalAgentId?: string;
  type: ExternalAgentType;
}): Promise<ExternalAgentAvailability> => {
  if (type !== CUSTOM_EXTERNAL_AGENT_TYPE) {
    return deviceService.checkCapability({ deviceId, platform: type });
  }

  const scan = await deviceService.scanAgents({ deviceId });
  if (scan.error) return { available: false, reason: scan.error };
  const listing = scan.externalAgents?.find((agent) => agent.id === externalAgentId);
  return listing
    ? { available: listing.available, reason: listing.reason }
    : { available: false, reason: 'Not registered on this device' };
};
