import type { LobeAgentAgencyConfig } from '@lobechat/types';

/**
 * Where a new agent runs, as the create form offers it. The cloud host is
 * listed but not yet selectable, so it is not a value here.
 */
export type CreateAgentDevice = 'local' | 'none' | 'sandbox';

/** One row of the create form's device choice. */
export type CreateAgentDeviceOption = CreateAgentDevice | 'cloudHost';

/**
 * Chat only. Most people submit the form without touching it, so the default
 * is the product's choice: until the cloud host is open, that choice is not to
 * put every new agent in a sandbox.
 */
export const DEFAULT_CREATE_AGENT_DEVICE: CreateAgentDevice = 'none';

/**
 * The rows in reading order: chat-only first as the default, this computer
 * where there is one (the desktop app), the cloud sandbox, and the cloud host
 * last while it is still to come; once it opens it moves to the top. The web
 * never points at the desktop app here: its answer to "where does it run" is
 * the cloud.
 */
export const resolveCreateAgentDeviceOptions = (desktop: boolean): CreateAgentDeviceOption[] =>
  desktop ? ['none', 'local', 'sandbox', 'cloudHost'] : ['none', 'sandbox', 'cloudHost'];

/**
 * The row an arrow key moves to, among the rows that can be chosen: the cloud
 * host is skipped while it is coming soon, and the ends wrap around as in a
 * native radio group. Undefined for any other key.
 */
export const stepCreateAgentDevice = (
  value: CreateAgentDevice,
  key: string,
  options: CreateAgentDeviceOption[],
): CreateAgentDevice | undefined => {
  const step =
    key === 'ArrowDown' || key === 'ArrowRight'
      ? 1
      : key === 'ArrowUp' || key === 'ArrowLeft'
        ? -1
        : 0;
  if (!step) return undefined;

  const selectable = options.filter(
    (option): option is CreateAgentDevice => option !== 'cloudHost',
  );
  const index = selectable.indexOf(value);
  return selectable[(index + step + selectable.length) % selectable.length];
};

/**
 * The `agencyConfig` a new agent is created with. `local` carries this
 * machine's gateway device id when it is known, so a run dispatched from the
 * web can still route to this desktop.
 */
export const createAgentDeviceAgencyConfig = (
  device: CreateAgentDevice,
  localDeviceId?: string,
): LobeAgentAgencyConfig =>
  device === 'local' && localDeviceId
    ? { boundDeviceId: localDeviceId, executionTarget: 'local' }
    : { executionTarget: device };

/**
 * An agent with somewhere to run opens on its chat, ready for its first task;
 * a chat-only agent opens on its profile, where its prompt and model are set.
 */
export const resolveCreatedAgentPath = (agentId: string, device: CreateAgentDevice) =>
  device === 'none' ? `/agent/${agentId}/profile` : `/agent/${agentId}`;
