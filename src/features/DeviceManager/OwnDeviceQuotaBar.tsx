'use client';

import { Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LaptopIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import OwnDeviceLimitUpgrade from '@/business/client/features/OwnDeviceLimitUpgrade';
import { useClientDataSWR } from '@/libs/swr';
import { deviceService } from '@/services/device';

export const OWN_DEVICE_QUOTA_KEY = 'device/ownDeviceQuota';

const styles = stylex.create({
  bar: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: '1px',
    paddingBlock: '10px',
    paddingInline: '14px',
  },
  full: {
    backgroundColor: cssVar.colorWarningBg,
    borderColor: cssVar.colorWarningBorder,
  },
});

interface OwnDeviceQuotaBarProps {
  /** Devices the page lists; a change (one added or removed) reads the quota again. */
  listedCount?: number;
  /** Render only once the pool is full (the connect wizard warns before you set a device up). */
  onlyWhenFull?: boolean;
  /** Which pool the page lists: the user's own devices, or the workspace's. */
  scope: 'personal' | 'workspace';
}

/**
 * How many own devices (desktop app, CLI) the pool holds against its plan
 * limit, above the device list. Once full it says new devices will be refused
 * and offers the upgrade. Renders nothing where no limit applies, which is
 * always the case in the open-source build.
 */
const OwnDeviceQuotaBar = memo<OwnDeviceQuotaBarProps>(({ listedCount, onlyWhenFull, scope }) => {
  const { t } = useTranslation('setting');
  const { data } = useClientDataSWR([OWN_DEVICE_QUOTA_KEY, scope, listedCount], () =>
    deviceService.getOwnDeviceQuota(scope),
  );

  if (!data || data.limit === null) return null;

  const full = data.count >= data.limit;
  if (onlyWhenFull && !full) return null;
  const usageKey =
    scope === 'workspace' ? 'devices.ownQuota.workspaceUsage' : 'devices.ownQuota.usage';

  return (
    <Flexbox
      horizontal
      align={'center'}
      {...stylex.props(styles.bar, full && styles.full)}
      gap={12}
      justify={'space-between'}
      wrap={'wrap'}
    >
      <Flexbox horizontal align={'center'} gap={8}>
        <Icon icon={LaptopIcon} />
        <Text fontSize={13}>{t(usageKey, { count: data.count, limit: data.limit })}</Text>
        {full && (
          <Text fontSize={13} type={'warning'}>
            {t('devices.ownQuota.full')}
          </Text>
        )}
      </Flexbox>
      {full && <OwnDeviceLimitUpgrade scope={scope} />}
    </Flexbox>
  );
});

OwnDeviceQuotaBar.displayName = 'OwnDeviceQuotaBar';

export default OwnDeviceQuotaBar;
