import { Slider } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import type { HingeControl } from './client/hingeControl';

const styles = stylex.create({
  slider: {
    position: 'absolute',
    zIndex: 1,
    insetBlockEnd: '16px',
    insetInline: 0,
    width: 'min(240px, 100% - 128px)',
    marginInline: 'auto',
  },
});

const HingeSlider = memo<{ hinge: HingeControl }>(({ hinge }) => {
  const { t } = useTranslation('device');
  const angle = useSyncExternalStore(hinge.subscribe, hinge.getAngle);

  return (
    <div {...stylex.props(styles.slider)}>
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
