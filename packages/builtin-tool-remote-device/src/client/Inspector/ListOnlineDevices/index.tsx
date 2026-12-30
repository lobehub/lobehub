'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListOnlineDevicesState } from '../../../types';

export const ListOnlineDevicesInspector = memo<
  BuiltinInspectorProps<undefined, ListOnlineDevicesState>
>(({ isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');
  const isPending = isArgumentsStreaming || isLoading;
  const deviceCount = pluginState?.devices?.length;

  return (
    <InspectorRow
      active={isPending}
      title={t('builtins.lobe-remote-device.apiName.listOnlineDevices')}
      meta={
        !isPending &&
        deviceCount !== undefined &&
        t('builtins.lobe-remote-device.inspector.onlineCount', { count: deviceCount })
      }
    />
  );
});

ListOnlineDevicesInspector.displayName = 'ListOnlineDevicesInspector';
