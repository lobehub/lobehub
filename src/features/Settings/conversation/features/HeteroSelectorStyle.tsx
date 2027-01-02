'use client';

import type { HeteroModelSelectorStyle } from '@lobechat/types';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ComponentType } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

const styles = stylex.create({
  group: { display: 'flex', gap: '8px' },
  option: {
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    width: '148px',
    paddingBlock: '8px',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: '8px',
    fontSize: '12px',
    color: cssVar.colorText,
    textAlign: 'start',
    backgroundColor: cssVar.colorBgContainer,
  },
  selected: {
    borderColor: cssVar.colorText,
    boxShadow: `0 0 0 1px ${cssVar.colorText}`,
  },
  preview: {
    display: 'block',
    width: '100%',
    height: '64px',
    borderRadius: '6px',
    backgroundColor: cssVar.colorFillQuaternary,
  },
  line: {
    fill: 'none',
    stroke: cssVar.colorTextTertiary,
    strokeWidth: 1.5,
    strokeLinecap: 'round',
  },
  surface: { fill: cssVar.colorFillSecondary },
  accent: { fill: 'none', stroke: '#8b5cf6', strokeWidth: 3, strokeLinecap: 'round' },
});

/** A menu of rows: the simple style, as it opens today. */
const SimplePreview = () => (
  <svg aria-hidden viewBox={'0 0 130 64'} {...stylex.props(styles.preview)}>
    <rect height={44} rx={6} width={56} x={37} y={10} {...stylex.props(styles.surface)} />
    {[20, 32, 44].map((y) => (
      <g key={y}>
        <line x1={44} x2={66} y1={y} y2={y} {...stylex.props(styles.line)} />
        <line x1={80} x2={86} y1={y} y2={y} {...stylex.props(styles.line)} />
      </g>
    ))}
  </svg>
);

/** A knob inside its effort arc: the creative style. */
const CreativePreview = () => (
  <svg aria-hidden viewBox={'0 0 130 64'} {...stylex.props(styles.preview)}>
    <path d={'M 47 46 A 20 20 0 1 1 83 46'} {...stylex.props(styles.line)} />
    <path d={'M 47 46 A 20 20 0 0 1 72 15'} {...stylex.props(styles.accent)} />
    <circle cx={65} cy={34} r={11} {...stylex.props(styles.surface)} />
    <line x1={65} x2={71} y1={34} y2={28} {...stylex.props(styles.line)} />
  </svg>
);

const OPTIONS = [
  { Preview: SimplePreview, value: 'simple' },
  { Preview: CreativePreview, value: 'advanced' },
] as const satisfies { Preview: ComponentType; value: HeteroModelSelectorStyle }[];

interface HeteroSelectorStyleProps {
  onChange: (value: HeteroModelSelectorStyle) => void;
  value: HeteroModelSelectorStyle;
}

/** Picks how the CLI agent model selector looks; it is never switched inside the open selector. */
const HeteroSelectorStyle = memo<HeteroSelectorStyleProps>(({ value, onChange }) => {
  const { t } = useTranslation('setting');

  return (
    <div
      aria-label={t('settingChatAppearance.heteroModelSelector.title')}
      role={'radiogroup'}
      {...stylex.props(styles.group)}
    >
      {OPTIONS.map(({ Preview, value: option }) => (
        <button
          aria-checked={value === option}
          key={option}
          role={'radio'}
          type={'button'}
          {...stylex.props(styles.option, value === option && styles.selected)}
          onClick={() => onChange(option)}
        >
          <Preview />
          {t(`settingChatAppearance.heteroModelSelector.options.${option}`)}
        </button>
      ))}
    </div>
  );
});

HeteroSelectorStyle.displayName = 'HeteroSelectorStyle';

export default HeteroSelectorStyle;
