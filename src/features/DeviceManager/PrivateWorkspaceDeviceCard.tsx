'use client';

import type { WorkspacePrivateDeviceItem } from '@lobechat/types';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { ActionIcon, confirmModal, DropdownMenu, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { CloudIcon, MoreVerticalIcon, Trash2Icon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import PrivateLockIcon from '@/components/PrivateLockIcon';
import UserAvatar from '@/components/UserAvatar';
import { ICON_SIZE } from '@/const/iconSize';

import { getDeviceIcon, getPlatformLabel } from './getDeviceIcon';
import {
  getManagedDeviceStatus,
  managedStatusLabelKey,
  presenceDotColor,
} from './managedDeviceStatus';
import { useRemoveWorkspacePrivateDevice } from './useWorkspacePrivateDevices';

const styles = stylex.create({
  body: {
    paddingBlockEnd: '16px',
    paddingBlockStart: '20px',
    paddingInline: '20px',
  },
  card: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: '1px',
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    overflow: 'hidden',
  },
  footer: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
    marginBlockStart: 'auto',
    minHeight: '46px',
    paddingBlock: '12px',
    paddingInline: '20px',
  },
  iconTile: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: '12px',
    color: cssVar.colorTextSecondary,
    display: 'flex',
    flexShrink: 0,
    height: '48px',
    justifyContent: 'center',
    width: '48px',
  },
  presence: {
    borderRadius: '50%',
    flexShrink: 0,
    height: '8px',
    width: '8px',
  },
  presenceColor: (backgroundColor: string) => ({
    backgroundColor,
  }),
  statusNotice: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderRadius: cssVar.borderRadius,
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    paddingBlock: '12px',
    paddingInline: '12px',
  },
});

interface PrivateWorkspaceDeviceCardProps {
  device: WorkspacePrivateDeviceItem;
}

/**
 * Redacted card for ANOTHER workspace member's private device, shown only to
 * workspace owners and admins. Intentionally non-navigable: exposes only the
 * enrolling member, coarse OS/cloud kind, liveness, and a remove action to
 * reclaim workspace device slots.
 */
const PrivateWorkspaceDeviceCard = memo<PrivateWorkspaceDeviceCardProps>(({ device }) => {
  const { t } = useTranslation('setting');
  const removePrivateDevice = useRemoveWorkspacePrivateDevice();

  const enrollerName =
    device.enroller.fullName ||
    device.enroller.username ||
    t('workspaceSetting.devices.unknownEnroller');
  const platformLabel = getPlatformLabel(device.platform);
  const managedStatus = getManagedDeviceStatus({
    channels: device.online
      ? [{ channel: null, connectedAt: device.lastSeen, hostname: null, platform: null }]
      : [],
    identitySource: device.isManaged ? MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE : null,
    managedPhase: device.managedPhase,
  });

  const activityText =
    managedStatus === 'sleeping'
      ? t('devices.managed.status.sleepingHint')
      : managedStatus
        ? t(managedStatusLabelKey[managedStatus])
        : device.online
          ? t('devices.status.online')
          : t('devices.lastSeen', { time: dayjs(device.lastSeen).fromNow() });

  const handleRemove = () =>
    confirmModal({
      content: t(
        device.isManaged
          ? 'workspaceSetting.devices.private.removeCloudConfirmDesc'
          : 'workspaceSetting.devices.private.removeConfirmDesc',
        { name: enrollerName },
      ),
      okButtonProps: { danger: true },
      okText: t('devices.actions.remove'),
      onOk: async () => {
        await removePrivateDevice.mutateAsync({ id: device.id });
      },
      title: t(
        device.isManaged
          ? 'workspaceSetting.devices.private.removeCloudConfirmTitle'
          : 'workspaceSetting.devices.private.removeConfirmTitle',
        { name: enrollerName },
      ),
    });

  return (
    <div {...stylex.props(styles.card)}>
      <Flexbox {...stylex.props(styles.body)} gap={20}>
        <Flexbox horizontal align={'flex-start'} gap={16}>
          <div {...stylex.props(styles.iconTile)}>
            {device.isManaged ? (
              <Icon icon={CloudIcon} size={ICON_SIZE.xl} />
            ) : (
              getDeviceIcon(device.platform, ICON_SIZE.xl)
            )}
          </div>

          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
              <Text ellipsis fontSize={16} weight={600}>
                {t(
                  device.isManaged
                    ? 'workspaceSetting.devices.private.cloudTitle'
                    : 'workspaceSetting.devices.private.title',
                )}
              </Text>
              <PrivateLockIcon />
            </Flexbox>
            <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
              <Text ellipsis fontSize={13} type={'secondary'}>
                {enrollerName}
              </Text>
              {platformLabel && (
                <Text fontSize={13} type={'secondary'}>
                  · {platformLabel}
                </Text>
              )}
            </Flexbox>
          </Flexbox>

          <Flexbox horizontal align={'center'} gap={8} style={{ flex: 'none' }}>
            <Tooltip title={t('workspaceSetting.devices.enrolledBy', { name: enrollerName })}>
              <UserAvatar avatar={device.enroller.avatar} name={enrollerName} size={20} />
            </Tooltip>
            <DropdownMenu
              placement={'bottomRight'}
              items={[
                {
                  danger: true,
                  icon: <Icon icon={Trash2Icon} />,
                  key: 'remove',
                  label: t('devices.actions.remove'),
                  onClick: handleRemove,
                },
              ]}
            >
              <ActionIcon icon={MoreVerticalIcon} size={'small'} />
            </DropdownMenu>
          </Flexbox>
        </Flexbox>

        <div {...stylex.props(styles.statusNotice)}>
          <Text fontSize={13} type={'secondary'} weight={500}>
            {t('workspaceSetting.devices.private.noticeTitle')}
          </Text>
          <Text color={cssVar.colorTextTertiary} fontSize={12}>
            {t('workspaceSetting.devices.private.noticeDesc')}
          </Text>
        </div>
      </Flexbox>

      <Flexbox horizontal align={'center'} {...stylex.props(styles.footer)} gap={8}>
        <span
          aria-hidden
          {...stylex.props(
            styles.presence,
            styles.presenceColor(presenceDotColor(managedStatus, device.online)),
          )}
        />
        <Text
          ellipsis
          fontSize={13}
          style={{ minWidth: 0 }}
          type={managedStatus === 'failed' ? 'danger' : 'secondary'}
        >
          {activityText}
        </Text>
      </Flexbox>
    </div>
  );
});

PrivateWorkspaceDeviceCard.displayName = 'PrivateWorkspaceDeviceCard';

export default PrivateWorkspaceDeviceCard;
