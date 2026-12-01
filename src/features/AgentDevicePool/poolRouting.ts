import { isDevicePoolRouted } from '@lobechat/heterogeneous-agents';
import { isAccountPoolRouted } from '@lobechat/heterogeneous-agents/quota';
import type { LobeAgentAgencyConfig } from '@lobechat/types';

/**
 * Whether an agent's own runs pick their device when they start — it is bound
 * to an account pool or a device pool — so no surface should ask for, wait on
 * or validate a single device for it. A pool with nothing runnable fails the
 * run with its own reason instead.
 */
export const isPoolRouted = (agencyConfig: LobeAgentAgencyConfig | null | undefined): boolean =>
  isAccountPoolRouted(agencyConfig) || isDevicePoolRouted(agencyConfig);
