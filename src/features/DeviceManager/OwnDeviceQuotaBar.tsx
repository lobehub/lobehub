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
    backgroundColor: cssVar.colorWarningBg,
    borderColor: cssVar.colorWarningBorder,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: '1px',
    paddingBlock: '10px',
    paddingInline: '14px',
  },
});

interface OwnDeviceQuotaBarProps {
  /** Which pool the action enrolls into: the user's own devices, or the workspace's. */
  scope: 'personal' | 'workspace';
}

/**
 * Warns inside the connect-device flow once the own-device pool (desktop app,
 * CLI) has reached its plan limit, and offers the upgrade. Renders nothing
 * while room remains or where no limit applies (the open-source build).
 */
const OwnDeviceQuotaBar = memo<OwnDeviceQuotaBarProps>(({ scope }) => {
  const { t } = useTranslation('setting');
  const { data } = useClientDataSWR([OWN_DEVICE_QUOTA_KEY, scope], () =>
    deviceService.getOwnDeviceQuota(scope),
  );

  if (!data || data.limit === null || data.count < data.limit) return null;

  const usageKey =
    scope === 'workspace' ? 'devices.ownQuota.workspaceUsage' : 'devices.ownQuota.usage';

  return (
    <Flexbox
      horizontal
      align={'center'}
      {...stylex.props(styles.bar)}
      gap={12}
      justify={'space-between'}
      wrap={'wrap'}
    >
      <Flexbox horizontal align={'center'} gap={8}>
        <Icon icon={LaptopIcon} />
        <Text fontSize={13}>{t(usageKey, { count: data.count, limit: data.limit })}</Text>
        <Text fontSize={13} type={'warning'}>
          {t('devices.ownQuota.full')}
        </Text>
      </Flexbox>
      <OwnDeviceLimitUpgrade scope={scope} />
    </Flexbox>
  );
});

OwnDeviceQuotaBar.displayName = 'OwnDeviceQuotaBar';

export default OwnDeviceQuotaBar;
