import type { LobeAgentAgencyConfig } from '@lobechat/types';

import type { CreateAgentCloudHostState } from '@/business/client/hooks/useBusinessCreateAgentCloudHost';

/**
 * Where a new agent runs, as the create form offers it. `cloudHost` is a
 * managed cloud device provisioned for the agent right after it is created,
 * where the deployment offers one (see `useBusinessCreateAgentCloudHost`).
 */
export type CreateAgentDevice = 'cloudHost' | 'local' | 'none' | 'sandbox';

/**
 * Chat only. Most people submit the form without touching it, so the default
 * is the product's choice: not to put every new agent in a sandbox or on a
 * host they did not ask for.
 */
export const DEFAULT_CREATE_AGENT_DEVICE: CreateAgentDevice = 'none';

/**
 * The rows in reading order: chat-only first as the default, this computer
 * where there is one (the desktop app), then the cloud sandbox. The cloud host
 * leads the list once the account can choose it; while it is only locked for
 * the account it stays last, listed so the form says the host exists; a
 * deployment without hosts lists none. The web never points at the desktop
 * app here: its answer to "where does it run" is the cloud.
 */
export const resolveCreateAgentDeviceOptions = (
  desktop: boolean,
  cloudHost: CreateAgentCloudHostState = 'hidden',
): CreateAgentDevice[] => {
  const base: CreateAgentDevice[] = desktop ? ['none', 'local', 'sandbox'] : ['none', 'sandbox'];
  if (cloudHost === 'available') return ['cloudHost', ...base];
  if (cloudHost === 'locked') return [...base, 'cloudHost'];
  return base;
};

/**
 * The row an arrow key moves to, among the rows that can be chosen: a locked
 * row is skipped, and the ends wrap around as in a native radio group.
 * Undefined for any other key.
 */
export const stepCreateAgentDevice = (
  value: CreateAgentDevice,
  key: string,
  options: CreateAgentDevice[],
  locked?: CreateAgentDevice,
): CreateAgentDevice | undefined => {
  const step =
    key === 'ArrowDown' || key === 'ArrowRight'
      ? 1
      : key === 'ArrowUp' || key === 'ArrowLeft'
        ? -1
        : 0;
  if (!step) return undefined;

  const selectable = options.filter((option) => option !== locked);
  const index = selectable.indexOf(value);
  return selectable[(index + step + selectable.length) % selectable.length];
};

/**
 * The `agencyConfig` a new agent is created with. `local` carries this
 * machine's gateway device id when it is known, so a run dispatched from the
 * web can still route to this desktop. `cloudHost` binds the host once it is
 * provisioned; until then the agent is chat-only, as it is when the user
 * leaves the provisioning without a host.
 */
export const createAgentDeviceAgencyConfig = (
  device: CreateAgentDevice,
  boundDeviceId?: string,
): LobeAgentAgencyConfig => {
  if (device === 'cloudHost') {
    return boundDeviceId
      ? { boundDeviceId, executionTarget: 'device' }
      : { executionTarget: 'none' };
  }
  return device === 'local' && boundDeviceId
    ? { boundDeviceId, executionTarget: 'local' }
    : { executionTarget: device };
};

/**
 * An agent with somewhere to run opens on its chat, ready for its first task;
 * a chat-only agent opens on its profile, where its prompt and model are set.
 */
export const resolveCreatedAgentPath = (agentId: string, device: CreateAgentDevice) =>
  device === 'none' ? `/agent/${agentId}/profile` : `/agent/${agentId}`;
