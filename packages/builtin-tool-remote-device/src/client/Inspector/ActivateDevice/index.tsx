'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ActivateDeviceParams, ActivateDeviceState } from '../../../types';

export const ActivateDeviceInspector = memo<
  BuiltinInspectorProps<ActivateDeviceParams, ActivateDeviceState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');
  const device = pluginState?.activatedDevice;
  const requestedDeviceId = args?.deviceId || partialArgs?.deviceId;
  const deviceLabel =
    device?.friendlyName ||
    device?.hostname ||
    (requestedDeviceId ? requestedDeviceId.slice(0, 12) : '');

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={deviceLabel}
      title={t('builtins.lobe-remote-device.apiName.activateDevice')}
    />
  );
});

ActivateDeviceInspector.displayName = 'ActivateDeviceInspector';
