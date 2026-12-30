import { memo } from 'react';

export interface HeteroEngineCodingPlanDeviceProps {
  agentId: string;
  canEdit: boolean;
  /** Render a trailing divider when more advanced rows follow this slot. */
  dividerAfter?: boolean;
  providerType: string;
}

/**
 * Cloud slot rendered at the top of the collapsed "Advanced settings" group inside Agent
 * Settings → Engine (`EngineEditor`) for the account-shared bound cloud device picker.
 * Nothing in OSS.
 */
const HeteroEngineCodingPlanDevice = memo<HeteroEngineCodingPlanDeviceProps>(() => null);

HeteroEngineCodingPlanDevice.displayName = 'HeteroEngineCodingPlanDevice';

export default HeteroEngineCodingPlanDevice;
