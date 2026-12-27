import { getFeatureDisabledToolIds } from '@lobechat/builtin-tools/featureGates';

import { getDeploymentDisabledToolIds } from '@/business/server/deploymentToolGate';
import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';

/**
 * Builtin tools a user's runs must not be offered: those behind a feature flag that is off for
 * them, and those the deployment withholds. A flag read failure keeps the flagged ones out.
 */
export const listGatedToolIds = async (user: {
  userId: string;
  workspaceId?: string;
}): Promise<string[]> => {
  const [featureFlags, deploymentDisabled] = await Promise.all([
    getServerFeatureFlagsStateFromRuntimeConfig(user.userId).catch(() => undefined),
    getDeploymentDisabledToolIds(user),
  ]);
  return [...getFeatureDisabledToolIds(featureFlags), ...deploymentDisabled];
};
