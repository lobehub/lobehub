import { isExternalAgentType } from '@lobechat/heterogeneous-agents';
import { type HeterogeneousProviderConfig, isCodingPlanDevice } from '@lobechat/types';
import isEqual from 'fast-deep-equal';

import type { ScopedTarget } from '@/features/HeterogeneousAgent/ExecutionEnvironment/executionScope';
import { useExecutionScope } from '@/features/HeterogeneousAgent/ExecutionEnvironment/useExecutionScope';
import { useProfileExecutionTarget } from '@/features/HeterogeneousAgent/ExecutionEnvironment/useProfileExecutionTarget';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useDeviceList } from '@/store/device';

export interface HeteroRuntimeConfig {
  /** One of the devices in use is a Coding Plan machine, which supplies its own credentials. */
  isCodingPlan: boolean;
  /** Other workspace members run with the same values. */
  isShared: boolean;
  provider: HeterogeneousProviderConfig;
}

const usesDevice = (value: ScopedTarget | undefined) =>
  value?.target === 'local' || (value?.target === 'device' && !!value.deviceId);

/**
 * What an agent's CLI is started with: its config directory and environment
 * variables. They belong to the agent, but only a run on a computer reads them,
 * so this is undefined when neither the workspace default nor the caller's own
 * pick is one, and for agents whose CLI is not started by us.
 */
export const useHeteroRuntimeConfig = (agentId: string): HeteroRuntimeConfig | undefined => {
  const provider = useAgentStore(
    (s) => agentByIdSelectors.getAgencyConfigById(agentId)(s)?.heterogeneousProvider,
    isEqual,
  );
  const { deviceId, isPending, panel, target } = useProfileExecutionTarget(agentId);
  const view = useExecutionScope(agentId);
  const { data: devices } = useDeviceList();

  if (!provider || isPending || panel.kind === 'runtime' || isExternalAgentType(provider.type))
    return;

  const effective: ScopedTarget = { deviceId, target };
  const own = view.canEditSelf && view.hasOverride ? effective : undefined;
  const targets = view.scoped ? [view.workspaceDefault, own] : [effective];
  if (!targets.some(usesDevice)) return;

  return {
    isCodingPlan: targets.some((value) => {
      const device =
        value?.target === 'device'
          ? devices?.find((item) => item.deviceId === value.deviceId)
          : undefined;
      return !!device && isCodingPlanDevice(device);
    }),
    isShared: view.scoped,
    provider,
  };
};
