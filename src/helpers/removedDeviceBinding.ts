import { isDesktop } from '@lobechat/const';
import type { LobeAgentAgencyConfig } from '@lobechat/types';

import { deviceSelectors, getDeviceStoreState } from '@/store/device';
import { getUserStoreState } from '@/store/user';

import {
  type CallerAgencyConfig,
  type RemovedDeviceBindingOptions,
  resolveCallerAgencyConfig,
} from './executionTarget';

/**
 * The removed-device verdict for a send path, read from the device replica at
 * dispatch time.
 */
export const getRemovedDeviceBindingOptions = (): RemovedDeviceBindingOptions => {
  const state = getDeviceStoreState();

  return {
    isDeviceRemoved: (deviceId) => deviceSelectors.isDeviceRemoved(deviceId)(state),
    localExecutionAvailable: isDesktop,
  };
};

/**
 * An agent's config as this caller runs it, read from the stores at dispatch
 * time: the shared row merged with the caller's own workspace override, minus
 * a pick whose device was removed. The non-reactive counterpart of
 * `useEffectiveAgencyConfig`, so a request is built from the target the
 * composer shows.
 *
 * Every workspace caller's override matters — a manager's / private owner's
 * `local` pick also lives in `agentDeviceOverrides` (the shared row must never
 * reference a personal device); `resolveAgentAgencyConfig` decides how it
 * applies per role.
 */
export const readCallerAgencyConfig = (
  agentId: string,
  sharedAgencyConfig: LobeAgentAgencyConfig | null | undefined,
  agent: { visibility?: 'private' | 'public'; workspaceId?: string | null } | undefined,
  canManage: boolean,
): CallerAgencyConfig =>
  resolveCallerAgencyConfig(
    sharedAgencyConfig,
    agent?.workspaceId
      ? getUserStoreState().workspaceUserPreference.agentDeviceOverrides?.[agentId]
      : undefined,
    { canManage, visibility: agent?.visibility, workspaceId: agent?.workspaceId },
    getRemovedDeviceBindingOptions(),
  );
