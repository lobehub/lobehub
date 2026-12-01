import { isRemoteHeterogeneousType } from './config';

/**
 * Whether runs of an agent go to its device pool (`agencyConfig.devicePoolId`)
 * instead of its bound device: a local CLI agent bound to a pool. A remote
 * platform agent runs where its platform lives, so a pool cannot route it.
 */
export const isDevicePoolRouted = (
  agencyConfig:
    { devicePoolId?: string | null; heterogeneousProvider?: { type?: string } } | null | undefined,
): boolean => {
  const type = agencyConfig?.heterogeneousProvider?.type;
  return !!agencyConfig?.devicePoolId && !!type && !isRemoteHeterogeneousType(type);
};
