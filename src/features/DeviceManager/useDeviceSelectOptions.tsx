'use client';

import type { DeviceListItem } from '@lobechat/types';
import { labelDevices } from '@lobechat/utils/deviceLabel';
import type { SelectOptions } from '@lobehub/ui';
import { Flexbox, Tag, Text } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ExecutionTargetDeviceStatus } from '@/features/ExecutionTargetPicker';

import { isCurrentMachineDevice, splitPickerDevices, useCurrentMachine } from './devicePicker';
import { getDeviceIcon } from './getDeviceIcon';
import { OfflineDevicesToggle } from './OfflineDevicesToggle';
import { SelectActionRow, SelectRowIcon } from './SelectRow';

/**
 * Select options for a plain device field, laid out like every other device
 * picker: this computer first and tagged, then reachable devices, offline ones
 * folded into a group at the end unless one of them is `selectedId`.
 */
export const useDeviceSelectOptions = (
  devices: DeviceListItem[],
  selectedId?: string,
): SelectOptions => {
  const { t } = useTranslation(['device', 'chat']);
  const currentMachine = useCurrentMachine();
  const [showOffline, setShowOffline] = useState(false);

  const labels = labelDevices(devices);
  const { available, offline } = splitPickerDevices(devices, currentMachine);
  const folded = offline.filter((device) => device.deviceId !== selectedId);
  const visible = [...available, ...offline.filter((device) => device.deviceId === selectedId)];

  const option = (device: DeviceListItem) => ({
    label: (
      <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
        <SelectRowIcon>{getDeviceIcon(device.platform, '1em')}</SelectRowIcon>
        <Text ellipsis>{labels.get(device.deviceId)}</Text>
        {isCurrentMachineDevice(device, currentMachine) && (
          <Tag size={'small'} style={{ flex: 'none' }}>
            {t('picker.thisDevice')}
          </Tag>
        )}
        {/* Every row says whether its machine is reachable: a dot and a word
            beside the name, as the other device pickers show it. */}
        <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
          <ExecutionTargetDeviceStatus
            offlineLabel={t('heteroAgent.executionTarget.offline', { ns: 'chat' })}
            online={device.online}
            onlineLabel={t('heteroAgent.executionTarget.online', { ns: 'chat' })}
            unknown={device.onlineUnknown}
            unknownLabel={t('heteroAgent.executionTarget.presenceChecking', { ns: 'chat' })}
          />
        </Text>
      </Flexbox>
    ),
    value: device.deviceId,
  });

  return [
    ...visible.map(option),
    ...(folded.length > 0
      ? [
          {
            label: (
              <SelectActionRow>
                <OfflineDevicesToggle
                  count={folded.length}
                  expanded={showOffline}
                  onToggle={() => setShowOffline((v) => !v)}
                />
              </SelectActionRow>
            ),
            options: showOffline ? folded.map(option) : [],
          },
        ]
      : []),
  ];
};
