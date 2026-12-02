import type { MessageSubscriptionRoute } from '@lobechat/types';
import { Icon, Text } from '@lobehub/ui';
import { LayersIcon, MonitorIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

interface SubscriptionRouteProps {
  route: MessageSubscriptionRoute;
}

/** Which account and device ran this turn, so a pool run and a device run read differently. */
const SubscriptionRoute = memo<SubscriptionRouteProps>(({ route }) => {
  const { t } = useTranslation('chat');
  const device = route.deviceName ?? route.deviceId;
  const label =
    route.mode === 'pool'
      ? route.deviceName || route.deviceId
        ? t('heteroAgent.subscriptionMode.route.pool', {
            account: route.accountName ?? '',
            device,
          })
        : t('heteroAgent.subscriptionMode.route.poolNoDevice', { account: route.accountName ?? '' })
      : t('heteroAgent.subscriptionMode.route.device', { device });

  return (
    <Text
      ellipsis
      fontSize={12}
      style={{ alignItems: 'center', display: 'inline-flex', gap: 4, maxWidth: 280 }}
      type={'secondary'}
    >
      <Icon icon={route.mode === 'pool' ? LayersIcon : MonitorIcon} size={12} />
      {label}
    </Text>
  );
});

SubscriptionRoute.displayName = 'SubscriptionRoute';

export default SubscriptionRoute;
