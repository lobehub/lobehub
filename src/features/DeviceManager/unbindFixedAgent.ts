import { agentService } from '@/services/agent';
import { useAgentStore } from '@/store/agent';
import { refreshAgentDeviceBindings } from '@/store/device/agentDeviceBinding';

/**
 * Release a fixed Workspace Agent's hold on its run device by switching its
 * execution-target policy back to member choice — the escape the device guard
 * names (`assertDeviceNotBoundToFixedAgent`). The device it pointed at stays
 * its default; members now pick their own, so the device can go.
 *
 * Only the agent's creator or the workspace primary owner may write the policy.
 * For anyone else the server drops the key from an otherwise successful write,
 * so callers must re-read the bindings to know whether it took.
 */
export const unbindFixedAgent = async (agentId: string): Promise<void> => {
  const result = await agentService.updateAgentConfig(agentId, {
    agencyConfig: { executionTargetSelectionPolicy: 'member' },
  });
  if (!result?.success) throw new Error(`Failed to unbind agent ${agentId}`);

  // Keep an already-loaded copy of the agent in step; never seed a partial one.
  const { agentMap, internal_dispatchAgentMap } = useAgentStore.getState();
  if (agentMap[agentId] && result.agent) internal_dispatchAgentMap(agentId, result.agent);
  void refreshAgentDeviceBindings();
};
