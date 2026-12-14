import type { DeviceListItem } from '@lobechat/types';

/**
 * The online devices an external agent can be bound to. A personal agent may use any of the
 * caller's devices; a workspace agent only the workspace's shared ones, plus the caller's own
 * private ones when the agent is private (the caller is then its sole runner).
 */
export const pickableExternalAgentDevices = (
  devices: DeviceListItem[] | undefined,
  { isPrivateAgent, isWorkspaceAgent }: { isPrivateAgent?: boolean; isWorkspaceAgent: boolean },
): DeviceListItem[] =>
  (devices ?? []).filter(
    (d) =>
      d.online &&
      (!isWorkspaceAgent ||
        (d.scope === 'workspace' && (d.visibility === 'public' || !!isPrivateAgent))),
  );
