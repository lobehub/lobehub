'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isCodingPlanDevice, isManagedCloudDevice } from '@lobechat/types';
import {
  ActionIcon,
  Button,
  copyToClipboard,
  DropdownMenu,
  Flexbox,
  Icon,
  Input,
  Tag,
  Text,
  toast,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ArrowLeftIcon,
  CloudIcon,
  CopyIcon,
  LockIcon,
  MoreHorizontalIcon,
  PencilIcon,
  ScreenShareIcon,
  SquareTerminalIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import ManagedDeviceResizeAction from '@/business/client/features/ManagedDeviceResizeAction';
import { ICON_SIZE } from '@/const/iconSize';
import { useRemoteView } from '@/features/DeviceStreaming/useRemoteView';

import { getDeviceIcon, getPlatformLabel } from './getDeviceIcon';
import ManagedDeviceBadge, { CodingPlanDeviceBadge } from './ManagedDeviceBadge';
import { formatManagedDeviceSpec } from './managedDeviceSpec';
import { getManagedDeviceStatus, presenceDotColor } from './managedDeviceStatus';
import { useDeviceActivityText } from './useDeviceActivityText';
import type { DeviceUpdate } from './useDeviceUpdate';

const styles = stylex.create({
  dot: { flex: 'none', width: '8px', height: '8px', borderRadius: '50%' },
  iconTile: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '48px',
    height: '48px',
    borderRadius: '12px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  iconTileCloud: {
    color: cssVar.colorInfoText,
    backgroundColor: cssVar.colorInfoBg,
    backgroundImage: 'none',
  },
});

interface DeviceDetailHeaderProps {
  canEdit: boolean;
  canOperate: boolean;
  device: DeviceListItem;
  isCurrent?: boolean;
  onBack: () => void;
  onOpenTerminal: () => void;
  update: DeviceUpdate;
}

/**
 * The top of the device detail page: whether the machine is up (one status
 * line) and what can be done with it right now (remote view, terminal). The
 * device id and renaming wait in the ⋯ menu.
 */
const DeviceDetailHeader = ({
  canEdit,
  canOperate,
  device,
  isCurrent,
  onBack,
  onOpenTerminal,
  update,
}: DeviceDetailHeaderProps) => {
  const { t } = useTranslation(['setting', 'device', 'common']);
  const remoteView = useRemoteView(device);
  const activityText = useDeviceActivityText(device);
  const [name, setName] = useState(device.friendlyName ?? '');
  const [editingName, setEditingName] = useState(false);

  const isManaged = isManagedCloudDevice(device);
  const managedStatus = getManagedDeviceStatus(device);
  const online = (device.channels ?? []).length > 0;
  const displayName = device.friendlyName || device.hostname || device.deviceId;
  const kind = isManaged
    ? formatManagedDeviceSpec(device.managedSpec, {
        formatCores: (count) => t('devices.spec.cores', { count }),
        formatGiB: (count) => t('devices.spec.gib', { count }),
      })
    : getPlatformLabel(device.platform, null, device.metadata);
  const statusLine = [activityText, kind].filter(Boolean).join(' · ');

  // The editor closes only once the rename lands, so a failed save keeps the
  // draft on screen for another try.
  const commitName = () => {
    // Enter then blur would otherwise send the same rename twice.
    if (update.isPending) return;
    const next = name.trim() || null;
    if (next === (device.friendlyName ?? null)) {
      setEditingName(false);
      return;
    }
    update.mutate(
      { deviceId: device.deviceId, friendlyName: next },
      { onSuccess: () => setEditingName(false) },
    );
  };

  const cancelName = () => {
    setName(device.friendlyName ?? '');
    setEditingName(false);
  };

  const menuItems = [
    ...(canEdit
      ? [
          {
            icon: <Icon icon={PencilIcon} />,
            key: 'rename',
            label: t('devices.detail.rename'),
            onClick: () => setEditingName(true),
          },
        ]
      : []),
    {
      icon: <Icon icon={CopyIcon} />,
      key: 'copyId',
      label: t('devices.detail.copyId'),
      onClick: async () => {
        await copyToClipboard(device.deviceId);
        toast.success(t('copySuccess', { ns: 'common' }));
      },
    },
  ];

  return (
    <Flexbox gap={16}>
      <Flexbox horizontal>
        <Button
          icon={<Icon icon={ArrowLeftIcon} />}
          size={'small'}
          variant={'ghost'}
          onClick={onBack}
        >
          {t('devices.detail.back')}
        </Button>
      </Flexbox>

      <Flexbox horizontal align={'center'} gap={16} wrap={'wrap'}>
        <span {...stylex.props(styles.iconTile, isManaged && styles.iconTileCloud)}>
          {isManaged ? (
            <Icon icon={CloudIcon} size={ICON_SIZE.xl} />
          ) : (
            getDeviceIcon(device.platform, ICON_SIZE.xl)
          )}
        </span>
        <Flexbox flex={1} gap={4} style={{ minWidth: 240 }}>
          {editingName ? (
            <Input
              autoFocus
              placeholder={t('devices.edit.friendlyNamePlaceholder')}
              style={{ fontSize: 18, fontWeight: 600, maxWidth: 480 }}
              value={name}
              onBlur={commitName}
              onChange={(e) => setName(e.target.value)}
              onPressEnter={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Escape') cancelName();
              }}
            />
          ) : (
            <Text ellipsis as={'h2'} fontSize={22} style={{ margin: 0 }} weight={600}>
              {displayName}
            </Text>
          )}
          <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }} wrap={'wrap'}>
            <span
              aria-hidden
              className={stylex.props(styles.dot).className}
              style={{ background: presenceDotColor(managedStatus, online) }}
            />
            <Text
              ellipsis
              fontSize={13}
              style={{ minWidth: 0 }}
              type={managedStatus === 'failed' ? 'danger' : 'secondary'}
            >
              {statusLine}
            </Text>
            {isManaged && <ManagedDeviceBadge />}
            {isCodingPlanDevice(device) && <CodingPlanDeviceBadge />}
            {isCurrent && <Tag size={'small'}>{t('devices.currentBadge')}</Tag>}
            {device.scope === 'workspace' && device.visibility === 'private' && (
              <Tag icon={<Icon icon={LockIcon} />} size={'small'}>
                {t('devices.visibilityTabs.private')}
              </Tag>
            )}
          </Flexbox>
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={8} style={{ flex: 'none' }}>
          {isManaged && canEdit && <ManagedDeviceResizeAction device={device} />}
          {remoteView.visible && (
            <Button
              icon={<Icon icon={ScreenShareIcon} />}
              variant={'primary'}
              title={t(
                device.platform === 'win32'
                  ? 'device:streaming.remoteViewDescPc'
                  : 'device:streaming.remoteViewDesc',
              )}
              onClick={() => void remoteView.open()}
            >
              {t('device:streaming.remoteView')}
            </Button>
          )}
          {canOperate && (
            <Button icon={<Icon icon={SquareTerminalIcon} />} onClick={onOpenTerminal}>
              {t('devices.detail.tabs.terminal')}
            </Button>
          )}
          <DropdownMenu items={menuItems} placement={'bottomRight'}>
            <ActionIcon icon={MoreHorizontalIcon} title={t('more', { ns: 'common' })} />
          </DropdownMenu>
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
};

export default DeviceDetailHeader;
