'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isCodingPlanDevice } from '@lobechat/types';
import { Icon, Tag, Tooltip } from '@lobehub/ui';
import { LockIcon, TriangleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { WorkspaceAdminCloudDeviceGovernance } from '@/business/client/hooks/useWorkspaceAdminCloudDevices';
import PrivateLockIcon from '@/components/PrivateLockIcon';
import PairingTag from '@/features/DeviceStreaming/Pairing/PairingTag';

import { CodingPlanDeviceBadge } from './ManagedDeviceBadge';

interface DeviceRowTagsProps {
  adminGovernance?: WorkspaceAdminCloudDeviceGovernance;
  device: DeviceListItem;
  enrollerName: string;
  isCurrent?: boolean;
}

/**
 * The tags beside a device's name: this machine, pairing for remote view, plan, private, shared
 * by, unstable identity.
 */
const DeviceRowTags = ({
  adminGovernance,
  device,
  enrollerName,
  isCurrent,
}: DeviceRowTagsProps) => {
  const { t } = useTranslation('setting');
  const isFallback = device.identitySource === 'fallback';

  return (
    <>
      {isCurrent && (
        <Tag size={'small'} style={{ flex: 'none' }}>
          {t('devices.currentBadge')}
        </Tag>
      )}
      <PairingTag device={device} isCurrent={isCurrent} />
      {isCodingPlanDevice(device) && <CodingPlanDeviceBadge />}
      {adminGovernance?.memberPrivateBadge ? (
        <Tooltip title={adminGovernance.privateLockTooltip}>
          <Tag
            color={'warning'}
            icon={<Icon icon={LockIcon} />}
            size={'small'}
            style={{ flex: 'none' }}
          >
            {adminGovernance.memberPrivateBadge}
          </Tag>
        </Tooltip>
      ) : (
        device.scope === 'workspace' &&
        device.visibility === 'private' && (
          <PrivateLockIcon title={adminGovernance?.privateLockTooltip} />
        )
      )}
      {device.scope === 'workspace' && device.sharedFromPersonal && (
        <Tag size={'small'} style={{ flex: 'none' }}>
          {t('devices.share.sharedByTag', { name: enrollerName })}
        </Tag>
      )}
      {isFallback && (
        <Tooltip title={t('devices.fallbackTooltip')}>
          <Tag icon={<Icon icon={TriangleAlertIcon} />} size={'small'} style={{ flex: 'none' }}>
            {t('devices.fallbackBadge')}
          </Tag>
        </Tooltip>
      )}
    </>
  );
};

export default DeviceRowTags;
