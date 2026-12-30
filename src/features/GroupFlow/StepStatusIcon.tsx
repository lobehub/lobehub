import type { FlowStepStatus } from '@lobechat/builtin-tool-group-management';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Center, Icon, Spin } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, MinusIcon, PauseIcon, SquareIcon, Undo2Icon, XIcon } from 'lucide-react';
import { memo } from 'react';

const styles = stylex.create({
  completed: { color: cssVar.colorSuccess, backgroundColor: cssVar.colorSuccessBg },
  error: { color: cssVar.colorError, backgroundColor: cssVar.colorErrorBg },
  pending: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    fontSize: '11px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
  },
  root: { flex: 'none', width: '18px', height: '18px', borderRadius: '50%' },
  skipped: { color: cssVar.colorTextQuaternary, backgroundColor: cssVar.colorFillTertiary },
  warning: { color: cssVar.colorWarning, backgroundColor: cssVar.colorWarningBg },
});

const ICONS = {
  completed: [CheckIcon, styles.completed],
  error: [XIcon, styles.error],
  rejected: [Undo2Icon, styles.warning],
  skipped: [MinusIcon, styles.skipped],
  stopped: [SquareIcon, styles.skipped],
  waiting: [PauseIcon, styles.warning],
} as const;

const StepStatusIcon = memo<{ number: number; status?: FlowStepStatus }>(({ number, status }) => {
  if (status === 'running')
    return (
      <Center {...stylex.props(styles.root)}>
        <Spin size={'small'} />
      </Center>
    );
  if (!status || status === 'pending')
    return <Center {...stylex.props(styles.root, styles.pending)}>{number}</Center>;

  const [icon, style] = ICONS[status];
  return (
    <Center {...stylex.props(styles.root, style)}>
      <Icon icon={icon} size={ICON_SIZE.xs} />
    </Center>
  );
});

StepStatusIcon.displayName = 'StepStatusIcon';

export default StepStatusIcon;
