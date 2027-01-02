'use client';

import type { ExpertiseRuleDirection } from '@lobechat/types';
// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the svg inside lobe-ui Icon has no slot
import { createStaticStyles, Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { BanIcon, CircleDashedIcon, type LucideIcon, SparklesIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { sx } from '@/styles/sx';

import { styles } from './styles';

const directionStyles = stylex.create({
  judged: {
    color: cssVar.colorTextSecondary,
  },
});

// The glyph takes the direction's colour while the label stays secondary.
const fallback = createStaticStyles(({ css, cssVar }) => ({
  directionNegative: css`
    & svg {
      color: ${cssVar.colorError};
    }
  `,
  directionPositive: css`
    & svg {
      color: ${cssVar.colorSuccess};
    }
  `,
}));

/** Shared with the document's property row, so the sheet and the document read the same. */
export const DIRECTION_ICON: Record<ExpertiseRuleDirection | 'unset', LucideIcon> = {
  negative: BanIcon,
  positive: SparklesIcon,
  unset: CircleDashedIcon,
};

interface DirectionToggleProps {
  disabled?: boolean;
  onChange: (next: ExpertiseRuleDirection) => void;
  value?: ExpertiseRuleDirection | null;
}

/**
 * The direction column is itself the switch, like the effect column: one click flips
 * positive ⇄ negative. A rule not judged yet shows a dashed mark; clicking it settles it as
 * positive, and the reviewer can flip on from there.
 */
const DirectionToggle = ({ disabled, onChange, value }: DirectionToggleProps) => {
  const { t } = useTranslation('memory');
  const key = value ?? 'unset';
  // Archived rules are never judged and cannot be switched, so do not promise either.
  const hint =
    disabled && !value ? t('rules.direction.unsetArchivedDesc') : t(`rules.direction.${key}Desc`);
  return (
    <Tooltip title={hint}>
      <span
        {...sx(
          styles.modeBtn,
          (value === 'positive' || value === 'negative') && directionStyles.judged,
          !value && styles.modeRemind,
          value === 'positive' && fallback.directionPositive,
          value === 'negative' && fallback.directionNegative,
        )}
        onClick={(e) => {
          e.stopPropagation();
          if (!disabled) onChange(value === 'positive' ? 'negative' : 'positive');
        }}
      >
        <Icon icon={DIRECTION_ICON[key]} />
        {value ? t(`rules.direction.${value}`) : '—'}
      </span>
    </Tooltip>
  );
};

export default DirectionToggle;
