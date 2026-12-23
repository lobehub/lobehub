import { ActionIcon, Button, ColorPicker, Flexbox, Popover, Segmented, Select } from '@lobehub/ui';
import { WallpaperIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { DeckActions } from './useDeckActions';

const ANGLES = [
  { key: 'horizontal', value: 0 },
  { key: 'diagonal', value: 45 },
  { key: 'vertical', value: 90 },
] as const;

const rgb = (color: string) => ({ rgb: color.slice(1, 7).toUpperCase() });

const PageBackground = ({ actions }: { actions: DeckActions }) => {
  const { t } = useTranslation('slides');
  const [type, setType] = useState<'gradient' | 'solid'>('solid');
  const [colors, setColors] = useState<[string, string]>(['#ffffff', '#d9e7ff']);
  const [angle, setAngle] = useState(90);

  const apply = (next: { angle?: number; colors?: [string, string]; type?: typeof type }) => {
    const [from, to] = next.colors ?? colors;
    if ((next.type ?? type) === 'solid') {
      actions.setBackground({ color: rgb(from), type: 'solid' });
      return;
    }
    actions.setBackground({
      gradient: {
        angle: next.angle ?? angle,
        stops: [
          { color: rgb(from), position: 0 },
          { color: rgb(to), position: 100_000 },
        ],
        type: 'linear',
      },
      type: 'gradient',
    });
  };

  const pick = (index: 0 | 1) => (color: string) => {
    const next: [string, string] = index === 0 ? [color, colors[1]] : [colors[0], color];
    setColors(next);
    apply({ colors: next });
  };

  return (
    <Popover
      placement={'bottomLeft'}
      trigger={'click'}
      content={
        <Flexbox gap={12} padding={4} style={{ width: 220 }}>
          <Segmented
            block
            size={'small'}
            value={type}
            options={[
              { label: t('toolbar.background.solid'), value: 'solid' },
              { label: t('toolbar.background.gradient'), value: 'gradient' },
            ]}
            onChange={(value) => {
              const next = value as typeof type;
              setType(next);
              apply({ type: next });
            }}
          />
          <Flexbox horizontal align={'center'} gap={8}>
            <ColorPicker value={colors[0]} onChangeComplete={pick(0)} />
            {type === 'gradient' && (
              <>
                <ColorPicker value={colors[1]} onChangeComplete={pick(1)} />
                <Select
                  aria-label={t('toolbar.background.angle')}
                  size={'small'}
                  style={{ flex: 1 }}
                  value={String(angle)}
                  options={ANGLES.map(({ key, value }) => ({
                    label: t(`toolbar.background.${key}`),
                    value: String(value),
                  }))}
                  onChange={(value) => {
                    setAngle(Number(value));
                    apply({ angle: Number(value) });
                  }}
                />
              </>
            )}
          </Flexbox>
          <Button block size={'small'} onClick={() => actions.setBackground(null)}>
            {t('toolbar.background.reset')}
          </Button>
        </Flexbox>
      }
    >
      <ActionIcon
        disabled={!actions.enabled}
        icon={WallpaperIcon}
        size={'small'}
        title={t('toolbar.background.title')}
      />
    </Popover>
  );
};

export default PageBackground;
