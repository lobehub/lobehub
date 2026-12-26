'use client';

import { ToolResult, ToolResultList, ToolResultStatus } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ActivateDeviceParams, ActivateDeviceState } from '../../../types';
import DeviceRow from '../DeviceRow';

const ActivateDevice = memo<BuiltinRenderProps<ActivateDeviceParams, ActivateDeviceState, string>>(
  ({ pluginState, content }) => {
    const { t } = useTranslation('plugin');
    const device = pluginState?.activatedDevice;

    if (device)
      return (
        <ToolResult>
          <ToolResultList>
            <DeviceRow device={device} />
          </ToolResultList>
        </ToolResult>
      );

    // A device that is offline or unknown fails without a thrown error: there is no
    // state, only the reason the runtime wrote.
    if (typeof content !== 'string' || !content) return null;

    return (
      <ToolResult>
        <ToolResultStatus
          title={t('builtins.lobe-remote-device.render.activationFailed')}
          tone={'error'}
        >
          {content}
        </ToolResultStatus>
      </ToolResult>
    );
  },
);

ActivateDevice.displayName = 'ActivateDevice';

export default ActivateDevice;
