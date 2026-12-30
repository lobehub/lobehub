'use client';

import { type DeviceListItem, isManagedCloudDevice } from '@lobechat/types';
import { Flexbox, Icon, Select, Tag, Text } from '@lobehub/ui';
import { CloudIcon, LaptopIcon } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getDeviceIcon } from '@/features/DeviceManager/getDeviceIcon';
import { OfflineDevicesToggle } from '@/features/DeviceManager/OfflineDevicesToggle';
import { SelectActionRow, SelectRowIcon } from '@/features/DeviceManager/SelectRow';

import { getScanDeviceOption } from './deviceListState';
import type { ScanTarget } from './useAgentScan';

/**
 * The switch's value for this computer. Not empty: the select reads an empty
 * value as no selection and would show a blank trigger.
 */
const LOCAL_TARGET_VALUE = '__local__';

const deviceLabel = (device: DeviceListItem) =>
  device.friendlyName || device.hostname || device.deviceId;

interface DeviceSwitchProps {
  /** Other devices that are online or still being checked. */
  available: DeviceListItem[];
  /** Shown to the right of the select (the rescan action). */
  extra?: ReactNode;
  localLabel: string;
  /** This computer's own row, when listed: it lends the local option its icon. */
  localRow?: DeviceListItem;
  offline: DeviceListItem[];
  onPick: (target: ScanTarget) => void;
  target: ScanTarget;
}

/** "Runs on": this computer first and tagged, other devices after, offline ones folded. */
export const DeviceSwitch = memo<DeviceSwitchProps>(
  ({ available, extra, localLabel, localRow, offline, onPick, target }) => {
    const { t } = useTranslation(['chat', 'device']);
    const [showOffline, setShowOffline] = useState(false);
    // An offline device stays visible while it is the one picked.
    const offlineExpanded =
      showOffline ||
      (target.kind === 'device' && offline.some((d) => d.deviceId === target.device.deviceId));

    const deviceOption = (device: DeviceListItem) => {
      const option = getScanDeviceOption(device);
      const isCloud = isManagedCloudDevice(device);
      return {
        disabled: option.disabled,
        label: (
          <Flexbox horizontal align={'center'} gap={8}>
            <SelectRowIcon>
              {isCloud ? <Icon icon={CloudIcon} /> : getDeviceIcon(device.platform, '1em')}
            </SelectRowIcon>
            <span>{deviceLabel(device)}</span>
            {!device.online && (
              <Text fontSize={12} type={'secondary'}>
                {t(option.label)}
              </Text>
            )}
          </Flexbox>
        ),
        value: device.deviceId,
      };
    };

    return (
      <Flexbox horizontal align={'center'} gap={8}>
        <Select
          aria-label={t('connectAgent.create.switchDevice')}
          popupMatchSelectWidth={false}
          style={{ flex: 1, minWidth: 0 }}
          value={target.kind === 'device' ? target.device.deviceId : LOCAL_TARGET_VALUE}
          options={[
            {
              label: (
                <Flexbox horizontal align={'center'} gap={8}>
                  <SelectRowIcon>
                    {localRow ? (
                      getDeviceIcon(localRow.platform, '1em')
                    ) : (
                      <Icon icon={LaptopIcon} />
                    )}
                  </SelectRowIcon>
                  <span>{localLabel}</span>
                  <Tag size={'small'} style={{ flex: 'none' }}>
                    {t('picker.thisDevice', { ns: 'device' })}
                  </Tag>
                </Flexbox>
              ),
              value: LOCAL_TARGET_VALUE,
            },
            ...available.map(deviceOption),
            ...(offline.length > 0
              ? [
                  {
                    label: (
                      <SelectActionRow>
                        <OfflineDevicesToggle
                          count={offline.length}
                          expanded={offlineExpanded}
                          onToggle={() => setShowOffline((v) => !v)}
                        />
                      </SelectActionRow>
                    ),
                    options: offlineExpanded ? offline.map(deviceOption) : [],
                  },
                ]
              : []),
          ]}
          onChange={(value) => {
            if (value === LOCAL_TARGET_VALUE) return onPick({ kind: 'local' });
            const device = [...available, ...offline].find((d) => d.deviceId === value);
            if (device) onPick({ device, kind: 'device' });
          }}
        />
        {extra}
      </Flexbox>
    );
  },
);

DeviceSwitch.displayName = 'ConnectAgentDeviceSwitch';
