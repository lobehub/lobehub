import { isDesktop, isHeterogeneousAgentModelId } from '@lobechat/const';
import { applicableAgentDeviceOverride } from '@lobechat/types';

import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import {
  applyWebDefaultTarget,
  isSandboxDefaultAvailable,
  resolveExecutionTarget,
} from '@/helpers/executionTarget';
import { getGatewayServerConfig, useIsGatewayModeEnabled } from '@/helpers/gatewayMode';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useUserStore } from '@/store/user';

import {
  type ExecutionScopeState,
  resolveExecutionScope,
  type ScopedTarget,
} from './executionScope';

export type { ScopedTarget } from './executionScope';

export interface ExecutionScopeView extends ExecutionScopeState {
  hasOverride: boolean;
  policy?: string;
  workspaceDefault: ScopedTarget;
}

export const useExecutionScope = (agentId: string): ExecutionScopeView => {
  const agent = useAgentStore((s) => s.agentMap[agentId]);
  const sharedAgencyConfig = useAgentStore(agentByIdSelectors.getAgencyConfigById(agentId));
  const isModelOnlyHetero = useAgentStore((s) =>
    isHeterogeneousAgentModelId(agentByIdSelectors.getAgentModelById(agentId)(s)),
  );
  const { canManageAgent } = useAgentManagementAccess(agentId);
  const deviceRoutingAvailable = useIsGatewayModeEnabled(agentId);
  const { data: fetchedPreference } = useUserStore((s) => s.useFetchWorkspaceUserPreference)();
  const storePreference = useUserStore((s) => s.workspaceUserPreference);
  const preference = fetchedPreference === undefined ? storePreference : (fetchedPreference ?? {});

  const policy = sharedAgencyConfig?.executionTargetSelectionPolicy;
  const override = applicableAgentDeviceOverride(preference.agentDeviceOverrides?.[agentId], {
    selectionPolicy: policy,
    visibility: agent?.visibility,
    workspaceId: agent?.workspaceId,
  });
  const hasOverride = override?.executionTarget !== undefined;
  const state = resolveExecutionScope({
    canManageAgent,
    hasOverride,
    isWorkspaceAgent: !!agent?.workspaceId,
    policy,
    visibility: agent?.visibility,
  });

  const serverConfig = getGatewayServerConfig();
  const webSandboxDefaultAvailable =
    !isDesktop &&
    deviceRoutingAvailable &&
    !!serverConfig?.deviceGatewayConfigured &&
    isSandboxDefaultAvailable(
      serverConfig?.sandbox ?? 'market',
      !!serverConfig?.enableMarketTrustedClient,
    );
  const followerConfig = applyWebDefaultTarget(sharedAgencyConfig, {
    isHetero: isModelOnlyHetero,
    sandboxAvailable: webSandboxDefaultAvailable,
  });
  const sharedTarget = resolveExecutionTarget(followerConfig, {
    clientExecutionAvailable: isDesktop,
    deviceRoutingAvailable,
    isHetero: !!followerConfig?.heterogeneousProvider,
    workspaceScoped: true,
  });

  return {
    ...state,
    hasOverride,
    policy,
    workspaceDefault: {
      deviceId: sharedTarget === 'device' ? followerConfig?.boundDeviceId : undefined,
      target: sharedTarget,
    },
  };
};
