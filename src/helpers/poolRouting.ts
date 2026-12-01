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

/**
 * The config a conversation of a pool-bound agent runs under: the device its
 * topic already ran on (a pool keeps a conversation there while it can), or
 * no device at all before its first run. The agent's own `boundDeviceId` is a
 * stale pick the pool no longer uses for these runs, so it must not name the
 * conversation's machine, its status card or its quota source.
 */
export const applyPoolRunDevice = (
  agencyConfig: LobeAgentAgencyConfig | undefined,
  topicDeviceId: string | undefined,
  currentDeviceId: string | undefined,
): LobeAgentAgencyConfig | undefined => {
  if (!isPoolRouted(agencyConfig)) return agencyConfig;
  if (!topicDeviceId)
    return { ...agencyConfig, boundDeviceId: undefined, executionTarget: 'device' };
  return {
    ...agencyConfig,
    boundDeviceId: topicDeviceId,
    executionTarget: topicDeviceId === currentDeviceId ? 'local' : 'device',
  };
};
