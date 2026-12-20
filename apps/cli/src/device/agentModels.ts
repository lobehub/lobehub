import type { DeviceControlDeps } from '@lobechat/device-control';
import { listHeterogeneousAgentModels } from '@lobechat/heterogeneous-agents/models';

/** A device probe inherits the local environment, including explicit empty
 * values. Never pass a missing value as a literal "undefined" to a child. */
export const listDeviceAgentModels: NonNullable<
  DeviceControlDeps['listHeterogeneousAgentModels']
> = (params) => {
  const env = Object.fromEntries(
    Object.entries({ ...process.env, ...params.env }).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
  return listHeterogeneousAgentModels({ ...params, env });
};
