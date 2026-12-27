import type { LobeAgentAgencyConfig } from '@lobechat/types';

import {
  isExecutionTargetUnselected,
  isHeterogeneousSandboxExecutionAvailable,
  isProjectDirectoryTargetDecided,
  type resolveExecutionTarget,
} from '@/helpers/executionTarget';

/** Why the composer needs a device picked before it can send. */
export type DeviceSelectionGap =
  /** The provider only runs on a device, and none is set. */
  | 'deviceOnly'
  /** Nothing was ever picked; `local` is only the desktop fallback, not a choice. */
  | 'unselected';

/**
 * A blank conversation staged in a project directory already has its machine:
 * the first send pins that directory's device (`resolveProjectDirectoryRun`),
 * and the picker shown there only rewrites `pendingNewTopicDirectory`. Asking
 * for an agent-level device would leave Send blocked with no way to clear it.
 */
export const resolveDeviceSelectionGap = ({
  agencyConfig,
  executionTarget,
  providerType,
  stagedDirectoryDeviceId,
}: {
  agencyConfig: LobeAgentAgencyConfig | undefined;
  executionTarget: ReturnType<typeof resolveExecutionTarget>;
  providerType: string | undefined;
  stagedDirectoryDeviceId: string | undefined;
}): DeviceSelectionGap | undefined => {
  if (!providerType) return;
  if (isProjectDirectoryTargetDecided(agencyConfig, stagedDirectoryDeviceId)) return;
  if (isExecutionTargetUnselected(agencyConfig, executionTarget)) return 'unselected';
  if (executionTarget === 'none' && !isHeterogeneousSandboxExecutionAvailable(providerType))
    return 'deviceOnly';
};
