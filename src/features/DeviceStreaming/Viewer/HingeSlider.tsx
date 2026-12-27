import { Slider } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import type { HingeControl } from './client/hingeControl';

const appear = stylex.keyframes({ from: { opacity: 0 } });

const styles = stylex.create({
  leaving: { opacity: 0, pointerEvents: 'none' },
  slider: {
    position: 'absolute',
    zIndex: 1,
    insetBlockEnd: '16px',
    insetInline: 0,
    width: 'min(240px, 100% - 128px)',
    marginInline: 'auto',
    // After the device has taken the picture from where the slider is.
    animationDelay: '300ms',
    animationDuration: { 'default': '200ms', '@media (prefers-reduced-motion: reduce)': '0s' },
    animationFillMode: 'backwards',
    animationName: appear,
    transitionDuration: '120ms',
    transitionProperty: 'opacity',
  },
});

interface HingeSliderProps {
  hinge: HingeControl;
  /** Fades out while the picture leaves the device. */
  leaving: boolean;
}

const HingeSlider = memo<HingeSliderProps>(({ hinge, leaving }) => {
  const { t } = useTranslation('device');
  const angle = useSyncExternalStore(hinge.subscribe, hinge.getAngle);

  return (
    <div inert={leaving} {...stylex.props(styles.slider, leaving && styles.leaving)}>
      <Slider
        aria-label={t('streaming.fold.angle')}
        max={180}
        min={0}
        value={Math.round(angle)}
        onChange={(value) => hinge.set(value)}
      />
    </div>
  );
});

HingeSlider.displayName = 'StreamHingeSlider';

export default HingeSlider;
