import { memo } from 'react';

export interface HeteroQuotaDeviceFooterProps {
  agentId: string;
  /** The bound execution device the quota panel samples. */
  deviceId: string;
  /** The agent's heterogeneous provider type, e.g. `claude-code`. */
  providerType: string;
}

/**
 * A row at the foot of a coding agent's quota panel for runs on a bound device, such as which
 * account those runs use. Nothing in the open-source build.
 */
const HeteroQuotaDeviceFooter = memo<HeteroQuotaDeviceFooterProps>(() => null);

HeteroQuotaDeviceFooter.displayName = 'HeteroQuotaDeviceFooter';

export default HeteroQuotaDeviceFooter;
