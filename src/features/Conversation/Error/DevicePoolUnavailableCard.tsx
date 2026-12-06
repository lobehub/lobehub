'use client';

import type { DevicePoolUnavailableErrorData } from '@lobechat/types';
import { Button, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import {
  CircleOffIcon,
  KeyRoundIcon,
  PauseCircleIcon,
  RotateCw,
  ServerCogIcon,
  ServerOffIcon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { DEVICE_POOLS_TAB_PATH } from '@/features/AgentDevicePool/AgentDevicePoolBinding';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import BaseErrorForm from './BaseErrorForm';

const ICONS: Record<DevicePoolUnavailableErrorData['reason'], typeof ServerCogIcon> = {
  'all-paused': PauseCircleIcon,
  'empty': ServerCogIcon,
  'error': CircleOffIcon,
  'device-not-in-pool': ServerCogIcon,
  'no-login': KeyRoundIcon,
  'not-found': ServerCogIcon,
  'offline': ServerOffIcon,
};

interface DevicePoolUnavailableCardProps {
  data: DevicePoolUnavailableErrorData;
  onRetry?: () => void;
}

/**
 * A run of a device-pool-bound agent that found no device. Says why in the
 * reader's words and leads to the pool, instead of the generic "service
 * unavailable" headline with JSON details.
 */
const DevicePoolUnavailableCard = memo<DevicePoolUnavailableCardProps>(({ data, onRetry }) => {
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const { reason } = data;

  return (
    <BaseErrorForm
      avatar={<Icon color={cssVar.colorWarning} icon={ICONS[reason]} size={24} />}
      desc={t(`heteroAgent.devicePool.error.desc.${reason}`)}
      title={t(`heteroAgent.devicePool.error.title.${reason}`)}
      action={
        <Flexbox horizontal gap={8} style={{ flex: 'none' }}>
          <Button onClick={() => navigate(DEVICE_POOLS_TAB_PATH)}>
            {t('heteroAgent.devicePool.error.viewPool')}
          </Button>
          {onRetry && (
            <Button icon={<Icon icon={RotateCw} />} type={'primary'} onClick={onRetry}>
              {t('heteroAgent.devicePool.error.retry')}
            </Button>
          )}
        </Flexbox>
      }
    />
  );
});

DevicePoolUnavailableCard.displayName = 'DevicePoolUnavailableCard';

export default DevicePoolUnavailableCard;
