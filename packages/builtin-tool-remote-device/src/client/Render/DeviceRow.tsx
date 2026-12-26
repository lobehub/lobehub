'use client';

import { ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import { Icon } from '@lobehub/ui';
import { MonitorIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { getPlatformLabel } from '@/features/DeviceManager/getDeviceIcon';

import type { DeviceAttachment } from '../../ExecutionRuntime/types';

/** A device by its name, then what tells two with the same name apart. */
const DeviceRow = memo<{ device: DeviceAttachment; showStatus?: boolean }>(
  ({ device, showStatus }) => {
    const { t } = useTranslation('plugin');

    return (
      <ToolResultRow
        icon={<Icon icon={MonitorIcon} />}
        title={device.friendlyName || device.hostname}
        description={[
          device.friendlyName ? device.hostname : undefined,
          getPlatformLabel(device.platform),
          device.scope && t(`builtins.lobe-remote-device.render.scope.${device.scope}`),
        ]
          .filter(Boolean)
          .join(' · ')}
        meta={
          showStatus &&
          t(
            device.online
              ? 'builtins.lobe-remote-device.render.online'
              : 'builtins.lobe-remote-device.render.offline',
          )
        }
      />
    );
  },
);

DeviceRow.displayName = 'DeviceRow';

export default DeviceRow;
