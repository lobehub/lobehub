'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceListItem, WorkspacePrivateDeviceItem } from '@lobechat/types';
import { Button, confirmModal, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { ChevronRightIcon, InfoIcon, LaptopIcon, ServerIcon, Trash2Icon } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import OwnDeviceLimitUpgrade from '@/business/client/features/OwnDeviceLimitUpgrade';
import PrivateLockIcon from '@/components/PrivateLockIcon';
import { ICON_SIZE } from '@/const/iconSize';
import { deviceService } from '@/services/device';
import { useDeviceList } from '@/store/device';
import { useElectronStore } from '@/store/electron';

import { removeConfirmDescKey } from './deviceCardActions';
import { runUnlessPinnedByFixedAgents } from './fixedAgentGuard';
import { openFixedAgentsBlockModal } from './FixedAgentsBlockModal';
import { getDeviceIcon } from './getDeviceIcon';
import { deriveOwnDeviceLimitGateView } from './ownDeviceLimitGateView';
import PresenceDot from './PresenceDot';
import { unbindFixedAgent } from './unbindFixedAgent';
import { useCanEditDevice } from './useCanEditDevice';
import { useDeviceActivityText } from './useDeviceActivityText';
import { useDeviceCardMutations } from './useDeviceCardMutations';
import {
  useCanManageWorkspacePrivateDevices,
  useRemoveWorkspacePrivateDevice,
  useWorkspacePrivateDevices,
} from './useWorkspacePrivateDevices';

const styles = stylex.create({
  chevron: {
    flexShrink: 0,
    transitionDuration: '0.15s',
    transitionProperty: 'transform',
    transitionTimingFunction: 'ease',
  },
  chevronOpen: {
    transform: 'rotate(90deg)',
  },
  countBadge: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorWarningBorder,
    borderRadius: '999px',
    borderStyle: 'solid',
    borderWidth: '1px',
    color: cssVar.colorWarningText,
    flexShrink: 0,
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 600,
    paddingBlock: '2px',
    paddingInline: '8px',
  },
  deviceIcon: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextSecondary,
    display: 'flex',
    flexShrink: 0,
    height: '32px',
    justifyContent: 'center',
    width: '32px',
  },
  deviceList: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: '1px',
    overflow: 'hidden',
  },
  deviceRow: {
    alignItems: 'center',
    display: 'flex',
    gap: '12px',
    paddingBlock: '8px',
    paddingInline: '12px',
  },
  deviceRowDivided: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
  },
  footnote: {
    alignItems: 'flex-start',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
    display: 'flex',
    gap: '6px',
    paddingBlockStart: '10px',
  },
  footnoteIcon: {
    color: cssVar.colorTextTertiary,
    flexShrink: 0,
    marginBlockStart: '2px',
  },
  heroCard: {
    backgroundColor: cssVar.colorWarningBg,
    borderColor: cssVar.colorWarningBorder,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: '1px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    paddingBlock: '16px',
    paddingInline: '16px',
  },
  heroIcon: {
    alignItems: 'center',
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorWarningBorder,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: '1px',
    color: cssVar.colorWarning,
    display: 'flex',
    flexShrink: 0,
    height: '32px',
    justifyContent: 'center',
    width: '32px',
  },
  meterFill: {
    backgroundColor: cssVar.colorWarning,
    borderRadius: '999px',
    height: '100%',
    width: '100%',
  },
  meterTrack: {
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: '999px',
    height: '4px',
    overflow: 'hidden',
    width: '100%',
  },
  reconnectBody: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
    paddingBlockStart: '16px',
  },
  reconnectToggle: {
    alignItems: 'center',
    appearance: 'none',
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    borderStyle: 'none',
    borderWidth: 0,
    color: {
      'default': cssVar.colorTextSecondary,
      ':hover': cssVar.colorText,
    },
    cursor: 'pointer',
    display: 'inline-flex',
    font: 'inherit',
    fontSize: '13px',
    gap: '6px',
    paddingBlock: '4px',
    paddingInline: 0,
    textAlign: 'start',
  },
  upgradeRow: {
    alignItems: 'center',
    display: { ':empty': 'none', 'default': 'flex' },
  },
});

interface OccupiedDeviceRowProps {
  canRemove: boolean;
  device: DeviceListItem;
  divided: boolean;
  isCurrent: boolean;
  onRemove: (device: DeviceListItem) => void;
  removing: boolean;
}

const OccupiedDeviceRow = memo<OccupiedDeviceRowProps>(
  ({ canRemove, device, divided, isCurrent, onRemove, removing }) => {
    const { t } = useTranslation('setting');
    const activityText = useDeviceActivityText(device);
    const displayName = device.friendlyName || device.hostname || device.deviceId;
    const online = (device.channels?.length ?? 0) > 0;

    return (
      <div {...stylex.props(styles.deviceRow, divided && styles.deviceRowDivided)}>
        <span {...stylex.props(styles.deviceIcon)}>
          {getDeviceIcon(device.platform, ICON_SIZE.md)}
        </span>
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
            <Text ellipsis fontSize={13} weight={500}>
              {displayName}
            </Text>
            {device.scope === 'workspace' && device.visibility === 'private' && <PrivateLockIcon />}
            {isCurrent && <Tag size={'small'}>{t('devices.currentBadge')}</Tag>}
          </Flexbox>
          <Text ellipsis fontSize={12} type={'secondary'}>
            <PresenceDot live={online} />{' '}
            <span style={{ marginInlineStart: 4 }}>{activityText}</span>
          </Text>
        </Flexbox>
        {canRemove && (
          <Button
            disabled={removing}
            icon={<Icon icon={Trash2Icon} />}
            loading={removing}
            size={'small'}
            variant={'outline'}
            onClick={() => onRemove(device)}
          >
            {t('devices.actions.remove')}
          </Button>
        )}
      </div>
    );
  },
);

OccupiedDeviceRow.displayName = 'OccupiedDeviceRow';

interface OccupiedPrivateDeviceRowProps {
  device: WorkspacePrivateDeviceItem;
  divided: boolean;
  onRemove: (device: WorkspacePrivateDeviceItem) => void;
  removing: boolean;
}

const OccupiedPrivateDeviceRow = memo<OccupiedPrivateDeviceRowProps>(
  ({ device, divided, onRemove, removing }) => {
    const { t } = useTranslation('setting');
    const enrollerName =
      device.enroller.fullName ||
      device.enroller.username ||
      t('workspaceSetting.devices.unknownEnroller');
    const activityText = device.online
      ? t('devices.status.online')
      : t('devices.lastSeen', { time: dayjs(device.lastSeen).fromNow() });

    return (
      <div {...stylex.props(styles.deviceRow, divided && styles.deviceRowDivided)}>
        <span {...stylex.props(styles.deviceIcon)}>
          {getDeviceIcon(device.platform, ICON_SIZE.md)}
        </span>
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
            <Text ellipsis fontSize={13} weight={500}>
              {t('workspaceSetting.devices.private.title')}
            </Text>
            <PrivateLockIcon />
            <Text ellipsis fontSize={12} type={'secondary'}>
              {enrollerName}
            </Text>
          </Flexbox>
          <Text ellipsis fontSize={12} type={'secondary'}>
            <PresenceDot live={device.online} />{' '}
            <span style={{ marginInlineStart: 4 }}>{activityText}</span>
          </Text>
        </Flexbox>
        <Button
          disabled={removing}
          icon={<Icon icon={Trash2Icon} />}
          loading={removing}
          size={'small'}
          variant={'outline'}
          onClick={() => onRemove(device)}
        >
          {t('devices.actions.remove')}
        </Button>
      </div>
    );
  },
);

OccupiedPrivateDeviceRow.displayName = 'OccupiedPrivateDeviceRow';

interface OwnDeviceLimitGateProps {
  /** Connection wizard shown inside the collapsible reconnect fallback. */
  connectSteps: ReactNode;
  /** Number of own devices currently registered in this pool. */
  count: number;
  /** Plan limit for own devices in this pool. */
  limit: number;
  /** Called right after a device is removed so the modal can celebrate an opened slot. */
  onSlotFreed?: () => void;
  scope: 'personal' | 'workspace';
}

/**
 * Full-quota decision view rendered inside `DeviceConnectModal` when the own-device
 * pool is at or over its plan limit. Focuses the modal on the two real paths forward
 * (upgrade plan or remove an existing device) while keeping existing-device reconnect
 * steps folded underneath so users are never led into a doomed enrollment flow.
 */
const OwnDeviceLimitGate = memo<OwnDeviceLimitGateProps>(
  ({ connectSteps, count, limit, onSlotFreed, scope }) => {
    const { t } = useTranslation('setting');
    const isWorkspace = scope === 'workspace';
    const [showReconnect, setShowReconnect] = useState(false);
    const [removingDeviceId, setRemovingDeviceId] = useState<string>();

    const { data: allDevices } = useDeviceList();
    const isWorkspaceAdminOrOwner = useCanManageWorkspacePrivateDevices();
    const canManagePrivateDevices = isWorkspace && isWorkspaceAdminOrOwner;
    const { data: privateDevices } = useWorkspacePrivateDevices(canManagePrivateDevices);
    const canEdit = useCanEditDevice();
    const { removeDevice } = useDeviceCardMutations(scope);
    const removePrivateDevice = useRemoveWorkspacePrivateDevice();
    const gatewayDeviceInfo = useElectronStore((s) => s.gatewayDeviceInfo);
    const currentDeviceId = !isWorkspace && isDesktop ? gatewayDeviceInfo?.deviceId : undefined;

    const {
      descKey,
      hiddenWorkspaceDevices,
      ownDevices,
      privateOwnDevices,
      removeCount,
      removeHeadingKey,
      titleKey,
    } = deriveOwnDeviceLimitGateView({
      allDevices,
      count,
      limit,
      privateDevices: canManagePrivateDevices ? privateDevices : undefined,
      scope,
    });

    const executeRemove = (device: DeviceListItem) => {
      setRemovingDeviceId(device.deviceId);
      void removeDevice
        .mutateAsync({ deviceId: device.deviceId })
        .then(() => {
          if (count - 1 < limit) onSlotFreed?.();
        })
        .catch(() => {
          // `useDeviceCardMutations` already surfaces localized error toasts.
        })
        .finally(() => {
          setRemovingDeviceId((current) => (current === device.deviceId ? undefined : current));
        });
    };

    const executeRemovePrivate = (device: WorkspacePrivateDeviceItem) => {
      setRemovingDeviceId(device.id);
      void removePrivateDevice
        .mutateAsync({ id: device.id })
        .then(() => {
          if (count - 1 < limit) onSlotFreed?.();
        })
        .catch(() => {
          // `useRemoveWorkspacePrivateDevice` already surfaces localized error toasts.
        })
        .finally(() => {
          setRemovingDeviceId((current) => (current === device.id ? undefined : current));
        });
    };

    const handleRemovePrivate = (device: WorkspacePrivateDeviceItem) => {
      const enrollerName =
        device.enroller.fullName ||
        device.enroller.username ||
        t('workspaceSetting.devices.unknownEnroller');
      confirmModal({
        content: t('workspaceSetting.devices.private.removeConfirmDesc', { name: enrollerName }),
        okButtonProps: { danger: true },
        okText: t('devices.actions.remove'),
        onOk: () => {
          executeRemovePrivate(device);
        },
        title: t('workspaceSetting.devices.private.removeConfirmTitle', { name: enrollerName }),
      });
    };

    const confirmRemove = (device: DeviceListItem) => {
      const isCurrent = !!currentDeviceId && device.deviceId === currentDeviceId;
      confirmModal({
        content: isCurrent
          ? `${t(removeConfirmDescKey(device))}\n\n${t('devices.remove.currentSessionWarning')}`
          : t(removeConfirmDescKey(device)),
        okButtonProps: { danger: true },
        okText: t('devices.actions.remove'),
        onOk: () => {
          executeRemove(device);
        },
        title: t('devices.remove.confirm'),
      });
    };

    const handleRemove = (device: DeviceListItem) => {
      void runUnlessPinnedByFixedAgents({
        device,
        fetchBindings: (deviceId) => deviceService.getFixedAgentBindings(deviceId),
        onBlocked: (bindings) =>
          openFixedAgentsBlockModal({
            bindings,
            continueText: t('devices.actions.remove'),
            fetchBindings: () => deviceService.getFixedAgentBindings(device.deviceId),
            onContinue: () => confirmRemove(device),
            title: t('devices.remove.blockedTitle'),
            unbind: unbindFixedAgent,
          }),
        proceed: () => confirmRemove(device),
      });
    };

    return (
      <Flexbox gap={16}>
        <div {...stylex.props(styles.heroCard)}>
          <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
            <Flexbox horizontal align={'center'} gap={10} style={{ minWidth: 0 }}>
              <span {...stylex.props(styles.heroIcon)}>
                <Icon icon={isWorkspace ? ServerIcon : LaptopIcon} size={ICON_SIZE.md} />
              </span>
              <Text fontSize={15} weight={600}>
                {t(titleKey)}
              </Text>
            </Flexbox>
            <span {...stylex.props(styles.countBadge)}>
              {t('devices.ownQuota.gate.countBadge', { count, limit })}
            </span>
          </Flexbox>

          <div {...stylex.props(styles.meterTrack)}>
            <div {...stylex.props(styles.meterFill)} />
          </div>

          <Text fontSize={13} lineHeight={1.6} type={'secondary'}>
            {t(descKey, { count, limit, removeCount })}
          </Text>

          <div {...stylex.props(styles.upgradeRow)}>
            <OwnDeviceLimitUpgrade scope={scope} />
          </div>

          <div {...stylex.props(styles.footnote)}>
            <Icon icon={InfoIcon} size={ICON_SIZE.sm} {...stylex.props(styles.footnoteIcon)} />
            <Text color={cssVar.colorTextTertiary} fontSize={12} lineHeight={1.5}>
              {t('devices.ownQuota.gate.cloudExemptHint')}
            </Text>
          </div>
        </div>

        {(ownDevices.length > 0 || privateOwnDevices.length > 0 || hiddenWorkspaceDevices > 0) && (
          <Flexbox gap={8}>
            <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
              <Text fontSize={13} type={'secondary'} weight={500}>
                {t(removeHeadingKey, { removeCount })}
              </Text>
            </Flexbox>

            {(ownDevices.length > 0 || privateOwnDevices.length > 0) && (
              <div {...stylex.props(styles.deviceList)}>
                {ownDevices.map((device, index) => (
                  <OccupiedDeviceRow
                    canRemove={canEdit(device)}
                    device={device}
                    divided={index > 0}
                    isCurrent={!!currentDeviceId && device.deviceId === currentDeviceId}
                    key={device.deviceId}
                    removing={removingDeviceId === device.deviceId}
                    onRemove={handleRemove}
                  />
                ))}
                {privateOwnDevices.map((device, index) => (
                  <OccupiedPrivateDeviceRow
                    device={device}
                    divided={ownDevices.length > 0 || index > 0}
                    key={device.id}
                    removing={removingDeviceId === device.id}
                    onRemove={handleRemovePrivate}
                  />
                ))}
              </div>
            )}

            {hiddenWorkspaceDevices > 0 && (
              <Text fontSize={12} type={'secondary'}>
                {t('devices.ownQuota.gate.hiddenWorkspaceDevices', {
                  count: hiddenWorkspaceDevices,
                })}
              </Text>
            )}
          </Flexbox>
        )}

        <Flexbox gap={12}>
          <button
            aria-expanded={showReconnect}
            type={'button'}
            {...stylex.props(styles.reconnectToggle)}
            onClick={() => setShowReconnect((prev) => !prev)}
          >
            <Icon
              icon={ChevronRightIcon}
              {...stylex.props(styles.chevron, showReconnect && styles.chevronOpen)}
            />
            <span>{t('devices.ownQuota.gate.reconnectToggle')}</span>
          </button>

          {showReconnect && (
            <div {...stylex.props(styles.reconnectBody)}>
              <Text fontSize={12} type={'secondary'}>
                {t('devices.ownQuota.gate.reconnectHint')}
              </Text>
              {connectSteps}
            </div>
          )}
        </Flexbox>
      </Flexbox>
    );
  },
);

OwnDeviceLimitGate.displayName = 'OwnDeviceLimitGate';

export default OwnDeviceLimitGate;
