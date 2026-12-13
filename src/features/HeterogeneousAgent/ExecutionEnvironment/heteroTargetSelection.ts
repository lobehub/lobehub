import type { DeviceExecutionTarget } from '@lobechat/types';

import { executionTargetValue } from '@/features/ExecutionTargetPicker';

export type PrivateDeviceBlock = 'fixed' | 'publicAgent';

/**
 * Why a picker cannot bind a private workspace device, if it cannot.
 *
 * A published Workspace Agent has ONE execution target that every member
 * resolves, and any pick — a member's under the `member` policy, a manager's
 * always — writes it. A private device resolves only for the member who
 * enrolled it, so the shared row of a published Agent must not name one
 * (`publicAgent`; the server rejects it), and under the `fixed` policy the
 * server's own contract check says the same (`fixed`,
 * `FixedAgentRequiresPublicWorkspaceDevice`). A private Agent has a single
 * runner, its owner, and its selection policy is dormant until publication
 * (publishing re-checks the fixed target), so any of the owner's private
 * devices is fine there. Personal agents have no private workspace devices at
 * all.
 */
export const getPrivateDeviceBlock = ({
  isWorkspaceAgent,
  selectionPolicy,
  visibility,
}: {
  /** Kept for call-site compatibility; the block no longer depends on role. */
  canManageAgent?: boolean;
  isWorkspaceAgent: boolean;
  selectionPolicy?: string;
  visibility?: 'private' | 'public';
}): PrivateDeviceBlock | undefined => {
  if (!isWorkspaceAgent) return;
  if (visibility === 'private') return;
  return selectionPolicy === 'fixed' ? 'fixed' : 'publicAgent';
};

/**
 * The picker value for a resolved target; undefined leaves the placeholder. A LobeHub agent
 * lists "Auto" as a choice of its own; "No device" is never a choice, so a `none` still held by
 * an old `fixed` contract shows the placeholder until the author picks a target. For a
 * heterogeneous agent `none` is the pending state that asks for a device.
 */
export const getTargetSelectValue = (
  target: DeviceExecutionTarget,
  deviceId: string | undefined,
  { builtin = false }: { builtin?: boolean } = {},
): string | undefined => {
  if (target === 'device') return deviceId ? executionTargetValue('device', deviceId) : undefined;
  if (target === 'local' || target === 'sandbox') return executionTargetValue(target);
  if (builtin && target === 'auto') return executionTargetValue(target);
};

export type TargetHint = 'default' | 'fixed' | 'overridden';

/** The one line under the picker: why it is locked, whose pick applies, or what it sets. */
export const getTargetHint = ({
  isOverridden,
  isSelectable,
}: {
  isOverridden: boolean;
  isSelectable: boolean;
}): TargetHint => (!isSelectable ? 'fixed' : isOverridden ? 'overridden' : 'default');
