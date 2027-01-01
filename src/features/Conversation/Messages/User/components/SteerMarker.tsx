import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleStop, CornerDownRight } from 'lucide-react';
import { AnimatePresence, useReducedMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { useTranslation } from 'react-i18next';

import StopLoadingIcon from '@/components/StopLoading';
import { ICON_SIZE } from '@/const/iconSize';

import type { SteerStopFeedback } from '../../../hooks/useSteerStopFeedback';

const styles = stylex.create({
  layer: { display: 'flex', gridColumnStart: '1', gridRowStart: '1' },
  marker: { display: 'grid', color: cssVar.colorTextSecondary },
});

// Both glyphs occupy the same cell, including during the crossfade. Even a
// one-pixel change in the marker can wrap a long steer onto another line.
const SteerMarker = ({ feedback }: { feedback?: SteerStopFeedback }) => {
  const { t } = useTranslation('chat');
  const reduced = useReducedMotion();
  const label = feedback ? t('pendingSteer.stopping') : t('steer.tag');
  const progress = feedback === 'progress' || feedback === 'slow';

  return (
    <Tooltip title={label}>
      <span
        aria-label={label}
        role={progress ? 'progressbar' : 'img'}
        {...stylex.props(styles.marker)}
      >
        <AnimatePresence initial={false}>
          <m.span
            aria-hidden
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            initial={{ opacity: 0 }}
            key={progress ? 'stop' : 'steer'}
            transition={{ duration: reduced ? 0 : 0.18 }}
            {...stylex.props(styles.layer)}
          >
            {progress ? (
              reduced ? (
                <Icon icon={CircleStop} size={ICON_SIZE.md} />
              ) : (
                <StopLoadingIcon size={ICON_SIZE.md} />
              )
            ) : (
              <Icon color={cssVar.colorTextTertiary} icon={CornerDownRight} size={ICON_SIZE.md} />
            )}
          </m.span>
        </AnimatePresence>
      </span>
    </Tooltip>
  );
};

export default SteerMarker;
