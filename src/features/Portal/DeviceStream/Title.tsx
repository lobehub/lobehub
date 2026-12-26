import { Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';

const Title = memo(() => {
  const { t } = useTranslation('device');
  const deviceName = useChatStore((s) => chatPortalSelectors.deviceStreamPortal(s)?.deviceName);

  return (
    <Text ellipsis={{ tooltipWhenOverflow: true }} style={{ minWidth: 0 }}>
      {deviceName ? t('streaming.portal.title', { name: deviceName }) : t('streaming.remoteView')}
    </Text>
  );
});

Title.displayName = 'PortalDeviceStreamTitle';

export default Title;
