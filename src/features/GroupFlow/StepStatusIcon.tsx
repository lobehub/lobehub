import type {
  FlowMemberResult,
  FlowRun,
  FlowStepStatus,
} from '@lobechat/builtin-tool-group-management';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Center, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Undo2Icon } from 'lucide-react';
import { memo } from 'react';

import { EXECUTION_STATUS_VISUALS, type ExecutionStatusVisual } from '@/components/ExecutionStatus';
import RingLoadingIcon from '@/components/RingLoading';

const styles = stylex.create({
  number: {
    borderRadius: '50%',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 600,
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillSecondary,
  },
  root: { flex: 'none', width: '20px', height: '20px' },
});

export type FlowState = 'running' | Exclude<FlowStepStatus, 'pending' | 'running'>;

/** The same glyphs as topics and tasks, so a state looks the same wherever it shows up. */
const VISUALS: Record<Exclude<FlowState, 'running'>, ExecutionStatusVisual> = {
  completed: EXECUTION_STATUS_VISUALS.completed,
  error: EXECUTION_STATUS_VISUALS.failed,
  rejected: { color: EXECUTION_STATUS_VISUALS.running.color, icon: Undo2Icon },
  skipped: EXECUTION_STATUS_VISUALS.canceled,
  stopped: EXECUTION_STATUS_VISUALS.canceled,
  waiting: EXECUTION_STATUS_VISUALS.waitingForHuman,
};

/** How a run stands, in the terms of its steps. */
export const runStateOf = (run: FlowRun): FlowState => {
  if (run.awaitsApproval) return 'waiting';
  if (run.status === 'waiting') return run.hold === 'error' ? 'error' : 'waiting';
  return run.status;
};

export const memberStateOf = (
  member: FlowMemberResult,
  { isWorking, sentBack }: { isWorking: boolean; sentBack: boolean },
): FlowState => {
  if (isWorking) return member.awaitsApproval ? 'waiting' : 'running';
  if (member.status === 'error') return 'error';
  if (member.status !== 'completed') return 'stopped';
  return sentBack ? 'rejected' : 'completed';
};

export const FlowStateIcon = memo<{ size?: number; state: FlowState }>(
  ({ size = ICON_SIZE.sm, state }) =>
    state === 'running' ? (
      <RingLoadingIcon
        ringColor={cssVar.colorWarningBorder}
        size={size}
        style={{ color: cssVar.colorWarning }}
      />
    ) : (
      <Icon color={VISUALS[state].color} icon={VISUALS[state].icon} size={size} />
    ),
);

FlowStateIcon.displayName = 'FlowStateIcon';

const StepStatusIcon = memo<{ number: number; status?: FlowStepStatus }>(({ number, status }) =>
  !status || status === 'pending' ? (
    <Center {...stylex.props(styles.root, styles.number)}>{number}</Center>
  ) : (
    <Center {...stylex.props(styles.root)}>
      <FlowStateIcon size={ICON_SIZE.md} state={status} />
    </Center>
  ),
);

StepStatusIcon.displayName = 'StepStatusIcon';

export default StepStatusIcon;
