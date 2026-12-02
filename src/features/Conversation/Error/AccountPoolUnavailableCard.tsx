'use client';

import type { AccountPoolUnavailableErrorData } from '@lobechat/types';
import { Button, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import dayjs from 'dayjs';
import {
  CircleArrowUpIcon,
  CircleOffIcon,
  HourglassIcon,
  LayersIcon,
  RotateCw,
  ServerOffIcon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentAccountPool } from '@/features/AgentAccountPool/useAgentAccountPool';
import { POOLS_TAB_PATH } from '@/features/SubscriptionAccounts/usePageTab';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import BaseErrorForm from './BaseErrorForm';

const ICONS: Record<AccountPoolUnavailableErrorData['reason'], typeof LayersIcon> = {
  'empty': LayersIcon,
  'error': CircleOffIcon,
  'exhausted': HourglassIcon,
  'not-found': LayersIcon,
  'offline': ServerOffIcon,
  'outdated': CircleArrowUpIcon,
  'provider-mismatch': LayersIcon,
};

/** `today 14:00` / `Mon 14:00`: the reader's own clock, unlike the server's UTC detail. */
const formatResetsAt = (at: number) =>
  dayjs(at).isSame(dayjs(), 'day') ? dayjs(at).format('HH:mm') : dayjs(at).format('MM-DD HH:mm');

interface AccountPoolUnavailableCardProps {
  /** The agent whose run failed: the card can switch it to its bound device. */
  agentId?: string;
  data: AccountPoolUnavailableErrorData;
  onRetry?: () => void;
}

/**
 * A run of a pool-bound agent that found no account and device. Says why in
 * the reader's words, when quota comes back, and leads to the pool, instead
 * of the generic "service unavailable" headline with JSON details.
 */
const AccountPoolUnavailableCard = memo<AccountPoolUnavailableCardProps>(
  ({ agentId, data, onRetry }) => {
    const { t } = useTranslation('chat');
    const navigate = useWorkspaceAwareNavigate();
    const { reason, resetsAt } = data;
    const { canManage, hasDeviceRoute, saving, setMode } = useAgentAccountPool(agentId ?? '');

    // No automatic fallback: the user decides to leave the pool, then re-sends.
    const switchToDevice = async () => {
      // With no device to run on a retry would only fail again: leave the pick to the user.
      if ((await setMode('device')) && hasDeviceRoute) onRetry?.();
    };

    const desc =
      reason === 'exhausted' && resetsAt
        ? t('heteroAgent.accountPool.error.desc.exhaustedUntil', { time: formatResetsAt(resetsAt) })
        : t(`heteroAgent.accountPool.error.desc.${reason}`);

    return (
      <BaseErrorForm
        avatar={<Icon color={cssVar.colorWarning} icon={ICONS[reason]} size={24} />}
        desc={desc}
        title={t(`heteroAgent.accountPool.error.title.${reason}`)}
        action={
          <Flexbox horizontal gap={8} style={{ flex: 'none' }}>
            <Button onClick={() => navigate(POOLS_TAB_PATH)}>
              {t('heteroAgent.accountPool.error.viewPool')}
            </Button>
            {agentId && canManage && (
              <Button loading={saving} onClick={() => void switchToDevice()}>
                {t('heteroAgent.accountPool.error.useDevice')}
              </Button>
            )}
            {onRetry && (
              <Button icon={<Icon icon={RotateCw} />} variant={'primary'} onClick={onRetry}>
                {t('heteroAgent.accountPool.error.retry')}
              </Button>
            )}
          </Flexbox>
        }
      />
    );
  },
);

AccountPoolUnavailableCard.displayName = 'AccountPoolUnavailableCard';

export default AccountPoolUnavailableCard;
