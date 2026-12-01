import type { AccountPoolFeatures } from '@lobechat/types';

import { evaluateFeatureFlag, type IFeatureFlags } from '@/config/featureFlags';
import { getServerFeatureFlagsFromRuntimeConfig } from '@/server/featureFlags';

/**
 * Whether drag-and-drop priority is open in this scope: a personal scope by
 * `account_pool_reorder` (user ids), a workspace by
 * `account_pool_reorder_workspaces` (workspace ids, or `true` for all).
 */
export const isPoolReorderEnabled = (
  flags: Pick<IFeatureFlags, 'account_pool_reorder' | 'account_pool_reorder_workspaces'>,
  userId: string,
  workspaceId?: string | null,
): boolean => {
  if (workspaceId) {
    const value = flags.account_pool_reorder_workspaces;
    return value === true || (Array.isArray(value) && value.includes(workspaceId));
  }
  return evaluateFeatureFlag(flags.account_pool_reorder, userId, 'account_pool_reorder') === true;
};

/** The account pool features open to this scope. */
export const getAccountPoolFeatures = async (
  userId: string,
  workspaceId?: string | null,
): Promise<AccountPoolFeatures> => {
  const flags = await getServerFeatureFlagsFromRuntimeConfig(userId);
  return { reorder: isPoolReorderEnabled(flags, userId, workspaceId) };
};
