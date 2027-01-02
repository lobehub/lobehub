'use client';

import type { DeviceListItem } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { groupDevicesByPresence } from './devicePresenceGroups';

const styles = stylex.create({
  divider: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  list: {
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  title: { paddingInline: '4px' },
});

interface DeviceListProps {
  devices: DeviceListItem[];
  /** Rows after the devices, such as the cloud machine offer. */
  footer?: ReactNode;
  renderDevice: (device: DeviceListItem) => ReactNode;
}

/** Devices as rows in one bordered list. */
export const DeviceList = ({ devices, footer, renderDevice }: DeviceListProps) => (
  <div {...stylex.props(styles.list)}>
    {devices.map((device, i) => (
      <div key={device.deviceId} {...stylex.props(i > 0 && styles.divider)}>
        {renderDevice(device)}
      </div>
    ))}
    {footer && <div {...stylex.props(devices.length > 0 && styles.divider)}>{footer}</div>}
  </div>
);

export const DeviceListTitle = ({ children }: { children: ReactNode }) => (
  <Text
    className={stylex.props(styles.title).className}
    fontSize={12}
    type={'secondary'}
    weight={500}
  >
    {children}
  </Text>
);

/**
 * Someone's own computers, online ones first under their own heading, so the
 * machines that can take a run now are found without reading every status.
 */
export const DevicePresenceSections = ({ devices, renderDevice }: DeviceListProps) => {
  const { t } = useTranslation('setting');
  const groups = groupDevicesByPresence(devices);
  if (!groups) return <DeviceList devices={devices} renderDevice={renderDevice} />;

  return (
    <Flexbox gap={20}>
      <Flexbox gap={8}>
        <DeviceListTitle>
          {t('devices.groups.online', { count: groups.online.length })}
        </DeviceListTitle>
        <DeviceList devices={groups.online} renderDevice={renderDevice} />
      </Flexbox>
      <Flexbox gap={8}>
        <DeviceListTitle>
          {t('devices.groups.offline', { count: groups.offline.length })}
        </DeviceListTitle>
        <DeviceList devices={groups.offline} renderDevice={renderDevice} />
      </Flexbox>
    </Flexbox>
  );
};
