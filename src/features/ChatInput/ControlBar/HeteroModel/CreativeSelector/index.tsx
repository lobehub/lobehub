'use client';

import { Popover, Tooltip } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import Trigger from '../../../components/SelectorTrigger';
import { getModelLabel, getModelOptionDescription } from '../labels';
import type { SelectorDimensionOption } from '../selectorView';
import type { UseHeteroSelectorParams } from '../useHeteroSelector';
import { useHeteroSelector } from '../useHeteroSelector';
import EffortDial from './EffortDial';
import ModelDrum from './ModelDrum';
import SpeedSpark from './SpeedSpark';
import { usePendingPick } from './usePendingPick';

/** Quiet time after the last spark tap before the speed is saved. */
const SPEED_SAVE_MS = 300;

const styles = stylex.create({
  // The dial's top label sits above its box, so the panel leaves room for it.
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    // The right-hand labels grow outward from the ring, past the dial's box.
    width: '468px',
    paddingBlockStart: '12px',
    paddingInlineEnd: '16px',
  },
  main: { display: 'flex', gap: '4px', alignItems: 'center' },
});

interface CreativeSelectorProps extends Omit<
  UseHeteroSelectorParams,
  'listCatalogModels' | 'open'
> {
  /** Shows the current values without opening; `permissionReason` says why on hover. */
  disabled?: boolean;
  permissionReason?: string;
}

/**
 * The "Creative" style of the CLI agent model selector: models on a drum,
 * reasoning effort as a knob on a dial, speed as a spark beside its readout. It offers
 * the same values as the simple menu and writes them the same way.
 */
const CreativeSelector = memo<CreativeSelectorProps>(
  ({ disabled, permissionReason, ...params }) => {
    const { t } = useTranslation('chat');
    const [open, setOpen] = useState(false);
    const { models, select, view } = useHeteroSelector({
      ...params,
      listCatalogModels: true,
      open,
    });

    const reasoning = view.dimensions.find((dimension) => dimension.key === 'reasoning');
    const speed = view.dimensions.find((dimension) => dimension.key === 'speed');
    const modelDimension = view.dimensions.find((dimension) => dimension.key === 'model');
    // Speed follows taps at once and saves when they pause; the arc and the chip
    // follow the shown value so nothing lags behind, or snaps back on a late reply.
    const speedPick = usePendingPick(
      speed?.current ?? view.speed,
      (value) => select('speed', value),
      SPEED_SAVE_MS,
    );
    const shownSpeed = speedPick.value;

    const modelOptions = useMemo<SelectorDimensionOption[]>(() => {
      if (!view.isCatalogModel) return modelDimension?.options ?? [];
      const defaultLabel = t('heteroAgent.modelSelector.default');
      return [
        view.defaultModelOption,
        ...(models ?? []).map((model) => ({
          desc: getModelOptionDescription(model.id),
          label: model.label ?? getModelLabel(model.id, defaultLabel),
          value: model.id,
        })),
      ];
    }, [modelDimension, models, t, view.defaultModelOption, view.isCatalogModel]);

    const trigger = (
      <Trigger
        aria-disabled={disabled}
        ariaLabel={view.ariaLabel}
        fast={shownSpeed === 'fast' || shownSpeed === 'ultrafast'}
        secondaryText={view.triggerLabel.secondaryText}
        style={disabled ? { cursor: 'default' } : undefined}
        text={view.triggerLabel.text}
      />
    );

    if (disabled) return <Tooltip title={permissionReason}>{trigger}</Tooltip>;

    const fastLevel = shownSpeed === 'ultrafast' ? 2 : shownSpeed === 'fast' ? 1 : 0;

    return (
      <Popover
        open={open}
        placement={'topRight'}
        trigger={'click'}
        content={
          <div {...stylex.props(styles.panel)}>
            <div {...stylex.props(styles.main)}>
              {modelOptions.length > 0 && (
                <ModelDrum
                  ariaLabel={t('heteroAgent.modelSelector.model')}
                  current={view.model}
                  locked={params.modelLocked}
                  options={modelOptions}
                  onPick={(value) => select('model', value)}
                />
              )}
              {reasoning && (
                <EffortDial
                  ariaLabel={reasoning.label}
                  current={reasoning.current}
                  fast={fastLevel}
                  options={reasoning.options}
                  accessory={
                    speed && (
                      <SpeedSpark
                        current={speedPick.value}
                        dimension={speed}
                        onPick={speedPick.pick}
                      />
                    )
                  }
                  onPick={(value) => select('reasoning', value)}
                />
              )}
            </div>
          </div>
        }
        onOpenChange={setOpen}
      >
        {trigger}
      </Popover>
    );
  },
);

CreativeSelector.displayName = 'HeteroModelCreativeSelector';

export default CreativeSelector;
