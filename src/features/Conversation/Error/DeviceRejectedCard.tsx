'use client';

import { Button, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { CircleSlashIcon, RotateCw } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import BaseErrorForm from './BaseErrorForm';

interface DeviceRejectedCardProps {
  onRetry?: () => void;
  /** The reason the device gave, shown as-is. */
  reason?: string;
}

/**
 * A run the device refused to start (account mismatch, unusable credential).
 * The reason is the point of the card, so it is shown directly instead of
 * behind the generic "Agent service unavailable" headline's details.
 */
const DeviceRejectedCard = memo<DeviceRejectedCardProps>(({ reason, onRetry }) => {
  const { t } = useTranslation('chat');

  return (
    <BaseErrorForm
      avatar={<Icon color={cssVar.colorWarning} icon={CircleSlashIcon} size={ICON_SIZE.xxl} />}
      desc={reason || t('heteroAgent.deviceRejected.fallback')}
      title={t('heteroAgent.deviceRejected.title')}
      action={
        onRetry && (
          <Button icon={<Icon icon={RotateCw} />} variant={'primary'} onClick={onRetry}>
            {t('heteroAgent.accountPool.error.retry')}
          </Button>
        )
      }
    />
  );
});

DeviceRejectedCard.displayName = 'DeviceRejectedCard';

export default DeviceRejectedCard;
