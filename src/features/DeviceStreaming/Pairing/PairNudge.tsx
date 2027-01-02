'use client';

import { Button, createModal, Flexbox, Icon, Text, useModalContext } from '@lobehub/ui';
import { t as translate } from 'i18next';
import { LaptopIcon, MonitorIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useDeviceList } from '@/store/device';
import { useElectronStore } from '@/store/electron';

import { deviceName, pairableDevices } from './devices';
import { showPairDialog } from './PairDialog';

const PairNudgeContent = () => {
  const { t } = useTranslation('device');
  const { close } = useModalContext();
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  const { data: devices } = useDeviceList();
  const online = pairableDevices(devices, currentDeviceId).filter((device) => device.online);

  return (
    <Flexbox gap={12}>
      <Text type={'secondary'}>{t('streaming.pairNudge.body')}</Text>
      <Flexbox gap={4}>
        {online.map((device) => (
          <Flexbox
            horizontal
            align={'center'}
            gap={12}
            key={device.deviceId}
            style={{ paddingBlock: 6 }}
          >
            <Icon icon={device.platform === 'darwin' ? LaptopIcon : MonitorIcon} />
            <Text ellipsis style={{ flex: 1, minWidth: 0 }}>
              {deviceName(device)}
            </Text>
            <Button
              size={'small'}
              type={'primary'}
              onClick={() =>
                showPairDialog({
                  deviceId: device.deviceId,
                  mode: 'host',
                  name: deviceName(device),
                })
              }
            >
              {t('streaming.access.pair')}
            </Button>
          </Flexbox>
        ))}
      </Flexbox>
      <Text fontSize={12} type={'secondary'}>
        {t('streaming.pairNudge.later')}
      </Text>
      <Flexbox horizontal justify={'flex-end'}>
        <Button onClick={() => close()}>{t('streaming.pairNudge.done')}</Button>
      </Flexbox>
    </Flexbox>
  );
};

/**
 * Right after this computer can be controlled remotely: offers to pair the account's other
 * devices now, while they are at hand, so they still get in once nobody is here.
 */
export const showPairNudge = () =>
  createModal({
    content: <PairNudgeContent />,
    footer: null,
    title: translate('streaming.pairNudge.title', { ns: 'device' }),
    width: 440,
  });
