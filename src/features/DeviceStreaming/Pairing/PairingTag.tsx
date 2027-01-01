'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceListItem } from '@lobechat/types';
import { Button, Tag, Tooltip } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { canHostStream } from '@/store/device';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

import { deviceName } from './devices';
import { showPairDialog } from './PairDialog';
import { usePairingStatus } from './usePairingStatus';

/**
 * On another computer's card: "Unattended" once this device may view it with nobody there, else a
 * way to pair with it while it can be streamed now (someone there compares the digits).
 */
const PairingTag = memo<{ device: DeviceListItem; isCurrent?: boolean }>(
  ({ device, isCurrent }) => {
    const { t } = useTranslation('device');
    const labEnabled = useUserStore(labPreferSelectors.enableDeviceStreaming);
    const { data: status } = usePairingStatus();
    if (!isDesktop || !labEnabled || isCurrent || device.scope !== 'personal' || !status)
      return null;

    if (status.hosts.includes(device.deviceId))
      return (
        <Tooltip title={t('streaming.access.unattendedTip')}>
          <Tag color={'success'} size={'small'} style={{ flex: 'none' }}>
            {t('streaming.access.unattended')}
          </Tag>
        </Tooltip>
      );
    if (!canHostStream(device)) return null;
    return (
      <Button
        size={'small'}
        style={{ flex: 'none' }}
        onClick={(event) => {
          event.stopPropagation();
          showPairDialog({ deviceId: device.deviceId, mode: 'viewer', name: deviceName(device) });
        }}
      >
        {t('streaming.access.pair')}
      </Button>
    );
  },
);

PairingTag.displayName = 'StreamingPairingTag';

export default PairingTag;
