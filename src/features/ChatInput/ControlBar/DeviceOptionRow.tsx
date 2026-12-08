'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isCodingPlanDevice, isManagedCloudDevice } from '@lobechat/types';
import { Button, Icon } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { RefreshCwIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import UserAvatar from '@/components/UserAvatar';
import { ExecutionTargetDeviceStatus, ExecutionTargetIcon } from '@/features/ExecutionTargetPicker';
import { isDevicePresenceUnknown } from '@/store/device';

import DeviceDetailPopover from './DeviceDetailPopover';
import { getDeviceOptionState } from './deviceOptionState';
import { handleDeviceRowKeyDown } from './deviceRowKeyDown';
import OptionRow from './OptionRow';

const styles = stylex.create({
  reconnectButton: { minHeight: '18px', paddingBlock: '0', paddingInline: '2px', fontSize: '11px' },
});

interface DeviceOptionRowProps {
  active: boolean;
  /**
   * Why this device cannot be picked for the current agent. The row is
   * disabled and the reason replaces its status line, so the user learns why
   * before trying instead of meeting a generic save error after.
   */
  blockedReason?: string;
  device: DeviceListItem;
  /** Replaces the machine name, e.g. "This computer" for this desktop's own row. */
  label?: string;
  onReconnect: () => void;
  onSelect: () => void;
  reconnecting: boolean;
  /**
   * Show who enrolled the machine at the row's end. For a shared workspace
   * pool, where the machines belong to different members.
   */
  showEnroller?: boolean;
  tags: ReactNode[];
}

/**
 * One device in the execution environment picker. Hovering it opens the
 * device's details beside the menu.
 */
const DeviceOptionRow = ({
  active,
  blockedReason,
  device,
  label,
  onReconnect,
  onSelect,
  reconnecting,
  showEnroller,
  tags,
}: DeviceOptionRowProps) => {
  const { t } = useTranslation(['chat', 'setting']);
  // A row restored from the persisted list is neither online nor offline yet.
  const presenceUnknown = isDevicePresenceUnknown(device);
  const { offlineLabelKey, reconnectLabelKey, selectable, showReconnect } = getDeviceOptionState(
    device,
    { blocked: !!blockedReason, presenceUnknown },
  );
  const enroller = showEnroller ? device.enroller : null;
  const enrollerName = enroller?.fullName || enroller?.username;

  return (
    <DeviceDetailPopover device={device}>
      <div
        data-testid={`device-option-${device.deviceId}`}
        onKeyDown={(event) => handleDeviceRowKeyDown(event, { disabled: !selectable, onSelect })}
      >
        <OptionRow
          compact
          active={active}
          disabled={!selectable}
          label={label ?? (device.friendlyName || device.hostname || device.deviceId)}
          desc={
            blockedReason || (
              <>
                <ExecutionTargetDeviceStatus
                  offlineLabel={t(offlineLabelKey)}
                  online={device.online}
                  unknown={presenceUnknown}
                  unknownLabel={t('heteroAgent.executionTarget.presenceChecking')}
                  onlineLabel={t('heteroAgent.executionTarget.onlineConnections', {
                    count: device.channels.length,
                  })}
                />
                {showReconnect ? (
                  <Button
                    className={stylex.props(styles.reconnectButton).className}
                    icon={<Icon icon={RefreshCwIcon} size={10} />}
                    loading={reconnecting}
                    size={'small'}
                    variant={'ghost'}
                    onClick={(event) => {
                      event.stopPropagation();
                      onReconnect();
                    }}
                  >
                    {t(reconnectLabelKey)}
                  </Button>
                ) : null}
              </>
            )
          }
          icon={
            <ExecutionTargetIcon
              devicePlatform={device.platform}
              isCloud={isManagedCloudDevice(device)}
              target={'device'}
            />
          }
          tags={
            isCodingPlanDevice(device)
              ? [t('heteroAgent.executionTarget.codingPlanTag'), ...tags]
              : tags
          }
          trailing={
            enroller ? (
              <UserAvatar
                avatar={enroller.avatar}
                name={enrollerName}
                size={20}
                title={t('workspaceSetting.devices.enrolledBy', {
                  name:
                    enrollerName ||
                    t('workspaceSetting.devices.unknownEnroller', { ns: 'setting' }),
                  ns: 'setting',
                })}
              />
            ) : undefined
          }
          onClick={onSelect}
        />
      </div>
    </DeviceDetailPopover>
  );
};

export default DeviceOptionRow;
