import type { DeviceListItem } from '@lobechat/types';

import type { FixedAgentBindings } from './FixedAgentsBlockModal';

/**
 * Run `proceed` (open the remove / make-private confirm) unless workspace
 * agents pin this device as their fixed run device — then hand the bindings to
 * `onBlocked` so the dialog names them before the user commits, instead of the
 * confirm failing with a generic toast.
 *
 * Only workspace devices can be pinned. A failed lookup falls through to the
 * normal confirm: the server guard still refuses the write, so the worst case
 * is the old toast, never a device that can't be removed.
 */
export const runUnlessPinnedByFixedAgents = async ({
  device,
  fetchBindings,
  onBlocked,
  proceed,
}: {
  device: Pick<DeviceListItem, 'deviceId' | 'scope'>;
  fetchBindings: (deviceId: string) => Promise<FixedAgentBindings>;
  onBlocked: (bindings: FixedAgentBindings) => void;
  proceed: () => void;
}): Promise<void> => {
  if (device.scope !== 'workspace') return proceed();

  let bindings: FixedAgentBindings;
  try {
    bindings = await fetchBindings(device.deviceId);
  } catch {
    return proceed();
  }

  if (bindings.agents.length + bindings.hiddenCount > 0) return onBlocked(bindings);
  proceed();
};
