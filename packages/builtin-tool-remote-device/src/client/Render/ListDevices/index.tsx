'use client';

import { ToolResult, ToolResultEmpty, ToolResultList } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListOnlineDevicesState } from '../../../types';
import DeviceRow from '../DeviceRow';

const ListDevices = memo<BuiltinRenderProps<undefined, ListOnlineDevicesState>>(
  ({ pluginState }) => {
    const { t } = useTranslation('plugin');
    const devices = pluginState?.devices ?? [];

    return (
      <ToolResult>
        {devices.length === 0 ? (
          <ToolResultEmpty>
            {t('builtins.lobe-remote-device.render.noOnlineDevices')}
          </ToolResultEmpty>
        ) : (
          <ToolResultList>
            {devices.map((device) => (
              <DeviceRow showStatus device={device} key={device.deviceId} />
            ))}
          </ToolResultList>
        )}
      </ToolResult>
    );
  },
);

ListDevices.displayName = 'ListDevices';

export default ListDevices;
