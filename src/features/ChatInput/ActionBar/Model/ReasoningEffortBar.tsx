import { Segmented, Slider } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReasoningEffortLevel } from 'model-bank';
import type { KeyboardEvent } from 'react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { sx } from '@/styles/sx';

import type { ReasoningEffortControl } from '../../hooks/useReasoningEffortControl';

const styles = stylex.create({
  dot: {
    position: 'absolute',
    insetBlockStart: '50%',
    transform: 'translate(-50%, -50%)',
    width: '4px',
    height: '4px',
    borderRadius: '50%',
    backgroundColor: cssVar.colorTextTertiary,
  },
  dotFilled: { backgroundColor: cssVar.colorBgElevated, opacity: 0.7 },
  effort: {
    display: 'flex',
    flexGrow: '1',
    flexShrink: '1',
    flexBasis: '200px',
    gap: '12px',
    alignItems: 'center',
    minWidth: 0,
  },
  label: { flexShrink: 0, fontSize: '12px', color: cssVar.colorTextTertiary },
  root: {
    display: 'flex',
    flexShrink: 0,
    flexWrap: 'wrap',
    rowGap: '8px',
    columnGap: '12px',
    alignItems: 'center',
    justifyContent: 'flex-end',
    minHeight: '40px',
    paddingBlockStart: '4px',
    paddingBlockEnd: '4px',
    paddingInline: '12px',
    backgroundColor: cssVar.colorFillQuaternary,
  },
  slider: { position: 'relative', flex: '1', minWidth: '96px' },
  /** A slim track, filled with a gradient that brightens toward the picked level. */
  track: { height: '4px', borderRadius: '2px' },
  fill: {
    backgroundImage: `linear-gradient(90deg, ${cssVar.colorTextTertiary}, ${cssVar.colorText})`,
  },
  /** A round white knob with a soft halo, which widens while hovered or dragged. */
  thumb: {
    width: '14px',
    height: '14px',
    borderRadius: '50%',
    backgroundColor: '#fff',
    boxShadow: {
      'default': `0 0 0 3px ${cssVar.colorFillSecondary}, 0 1px 3px rgb(0 0 0 / 35%)`,
      ':hover': `0 0 0 5px ${cssVar.colorFill}, 0 1px 3px rgb(0 0 0 / 35%)`,
      ':focus-within': `0 0 0 5px ${cssVar.colorFill}, 0 1px 3px rgb(0 0 0 / 35%)`,
    },
  },
  stops: { pointerEvents: 'none', position: 'absolute', zIndex: 1, inset: 0 },
  value: {
    flexShrink: 0,
    minWidth: '28px',
    fontSize: '13px',
    fontWeight: 500,
    color: cssVar.colorText,
  },
});

/**
 * Keys the slider and the segmented control act on. The host menu would
 * otherwise take them for item navigation and move focus off the control.
 */
const CONTROL_KEYS = new Set([
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'End',
  'Enter',
  'Home',
  'PageDown',
  'PageUp',
]);

const keepControlKeys = (event: KeyboardEvent) => {
  if (CONTROL_KEYS.has(event.key)) event.stopPropagation();
};

const SLIDER_CLASSNAMES = {
  indicator: stylex.props(styles.fill).className,
  thumb: stylex.props(styles.thumb).className,
  track: stylex.props(styles.track).className,
};

interface ReasoningEffortBarProps {
  effort: ReasoningEffortControl;
}

/**
 * Reasoning effort (and reasoning mode, when the model has one) of the selected
 * model as one always-visible row, so neither needs a submenu of its own. The
 * model panel pins it as its footer; a locked model shows it alone.
 *
 * Mount it keyed by model, so a level mid-drag never carries over to the next
 * model's levels.
 */
const ReasoningEffortBar = memo<ReasoningEffortBarProps>(({ effort }) => {
  const { t } = useTranslation('chat');
  const { effortLevels, effortValue, hasEffort, hasReasoningMode, modeLevels, modeValue, select } =
    effort;

  /** The level under the pointer while dragging; saved only on release. */
  const [dragLevel, setDragLevel] = useState<ReasoningEffortLevel>();

  const commit = (level: ReasoningEffortLevel) => {
    setDragLevel(undefined);
    if (level !== effortValue) select({ reasoningEffort: level });
  };

  const shownLevel = dragLevel ?? effortValue;
  const index = shownLevel ? effortLevels.indexOf(shownLevel) : -1;
  const stops = effortLevels.length - 1;

  return (
    <div {...stylex.props(styles.root)} onKeyDown={keepControlKeys}>
      {hasEffort && (
        <div {...stylex.props(styles.effort)}>
          <span {...stylex.props(styles.label)}>{t('reasoningEffort.title')}</span>
          <span {...stylex.props(styles.value)}>
            {shownLevel ? t(`reasoningEffort.levels.${shownLevel}`) : null}
          </span>
          {stops > 0 && (
            <div {...stylex.props(styles.slider)}>
              <Slider
                aria-label={t('reasoningEffort.title')}
                classNames={SLIDER_CLASSNAMES}
                max={stops}
                min={0}
                step={1}
                value={Math.max(index, 0)}
                onChange={(next) => setDragLevel(effortLevels[next])}
                onChangeComplete={(next) => {
                  const level = effortLevels[next];
                  if (level) commit(level);
                }}
              />
              {/* Every level stays visible as a dot: the track alone would not show
                  how many levels this model offers. The thumb marks the current one,
                  and a dot drawn over it would sit on top of the thumb. */}
              <div aria-hidden {...stylex.props(styles.stops)}>
                {effortLevels.map((level, i) =>
                  i === index ? null : (
                    <span
                      key={level}
                      {...sx(styles.dot, i < index && styles.dotFilled, {
                        insetInlineStart: `${(i / stops) * 100}%`,
                      })}
                    />
                  ),
                )}
              </div>
            </div>
          )}
        </div>
      )}
      {hasReasoningMode && (
        <Segmented
          aria-label={t('extendParams.reasoningMode.title')}
          size={'small'}
          value={modeValue}
          variant={'outlined'}
          options={modeLevels.map((mode) => ({
            label: t(`reasoningEffort.mode.${mode}`),
            value: mode,
          }))}
          onChange={(mode) => select({ reasoningMode: mode as typeof modeValue })}
        />
      )}
    </div>
  );
});

ReasoningEffortBar.displayName = 'ReasoningEffortBar';

export default ReasoningEffortBar;
