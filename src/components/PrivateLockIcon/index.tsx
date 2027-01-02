'use client';

import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { LockIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

interface PrivateLockIconProps {
  title?: string;
}

/**
 * Marks a private row in a workspace list that shows private and shared rows
 * together: the sidebar's Agents section, and the device, subscription
 * account, environment and credential settings lists.
 */
const PrivateLockIcon = memo<PrivateLockIconProps>(({ title }) => {
  const { t } = useTranslation('common');
  const label = title ?? t('navPanel.privateTooltip');

  return (
    <Tooltip title={label}>
      <span
        aria-label={label}
        data-testid="private-lock"
        role="img"
        style={{
          color: cssVar.colorTextTertiary,
          display: 'inline-flex',
          flex: 'none',
          verticalAlign: 'middle',
        }}
      >
        <Icon icon={LockIcon} size={ICON_SIZE.xs} />
      </span>
    </Tooltip>
  );
});

PrivateLockIcon.displayName = 'PrivateLockIcon';

export default PrivateLockIcon;
