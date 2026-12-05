import { Progress } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const styles = stylex.create({
  root: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 4,
    borderRadius: '50%',
    backgroundColor: cssVar.colorBgMask,
  },
  percent: { color: cssVar.colorTextLightSolid },
});

interface ProgressRingProps {
  label: string;
  percent: number;
  /** Write the percentage inside the ring. */
  showPercent?: boolean;
}

/** `Progress` writes inside a circle only from 40px. */
const SIZE = 28;
const SIZE_WITH_PERCENT = 40;

/**
 * A determinate ring centred on an image. Unlike the composer's `UploadIndicator` (an
 * indeterminate spinner on a small chip), a sent image is large enough for the real percentage
 * to be worth showing.
 */
const ProgressRing = ({ label, percent, showPercent }: ProgressRingProps) => (
  <span {...stylex.props(styles.root)}>
    <Progress
      aria-label={label}
      aria-valuenow={percent}
      percent={percent}
      showInfo={!!showPercent}
      size={showPercent ? SIZE_WITH_PERCENT : SIZE}
      strokeColor={cssVar.colorTextLightSolid}
      type={'circle'}
      format={
        showPercent
          ? (value) => <span {...stylex.props(styles.percent)}>{Math.round(value)}%</span>
          : undefined
      }
    />
  </span>
);

export default ProgressRing;
