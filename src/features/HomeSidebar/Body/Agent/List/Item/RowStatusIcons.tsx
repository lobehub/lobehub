'use client';

import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { PinIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import PrivateLockIcon from '@/components/PrivateLockIcon';
import { ICON_SIZE } from '@/const/iconSize';

const styles = stylex.create({
  icon: {
    color: cssVar.colorTextTertiary,
    display: 'inline-flex',
    flexShrink: 0,
    verticalAlign: 'middle',
  },
  root: {
    alignItems: 'center',
    display: 'inline-flex',
    gap: '4px',
    paddingInlineEnd: '4px',
  },
});

interface RowStatusIconsProps {
  isMyPinned: boolean;
  isPrivate: boolean;
}

/**
 * Passive trailing status indicators shared by sidebar agent and group rows.
 * Private lock and pin use the same glyph size (`ICON_SIZE.xs`), neutral text
 * token (`colorTextTertiary`), and non-focusable `role="img"` semantics so
 * every row aligns on one vertical axis without dead tab stops.
 */
const RowStatusIcons = memo<RowStatusIconsProps>(({ isMyPinned, isPrivate }) => {
  const { t } = useTranslation('common');

  if (!isMyPinned && !isPrivate) return null;

  const pinnedLabel = t('navPanel.pinnedTooltip');

  return (
    <span {...stylex.props(styles.root)}>
      {isPrivate && <PrivateLockIcon />}
      {isMyPinned && (
        <Tooltip title={pinnedLabel}>
          <span
            aria-label={pinnedLabel}
            data-testid="pinned-indicator"
            role="img"
            {...stylex.props(styles.icon)}
          >
            <Icon icon={PinIcon} size={ICON_SIZE.xs} />
          </span>
        </Tooltip>
      )}
    </span>
  );
});

RowStatusIcons.displayName = 'RowStatusIcons';

export default RowStatusIcons;
