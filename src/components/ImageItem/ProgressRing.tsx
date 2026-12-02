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
});

interface ProgressRingProps {
  label: string;
  percent: number;
  size?: number;
}

/**
 * A determinate ring centred on an image. Unlike the composer's `UploadIndicator` (an
 * indeterminate spinner on a small chip), a sent image is large enough for the real percentage
 * to be worth showing.
 */
const ProgressRing = ({ label, percent, size = 28 }: ProgressRingProps) => (
  <span {...stylex.props(styles.root)}>
    <Progress
      aria-label={label}
      aria-valuenow={percent}
      percent={percent}
      showInfo={false}
      size={size}
      strokeColor={cssVar.colorTextLightSolid}
      type={'circle'}
    />
  </span>
);

export default ProgressRing;
