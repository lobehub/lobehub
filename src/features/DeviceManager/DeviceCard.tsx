'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import { deviceClientKinds } from '@lobechat/utils/deviceLabel';
import {
  ActionIcon,
  confirmModal,
  createStaticStyles,
  cssVar,
  DropdownMenu,
  Flexbox,
  Icon,
  Tag,
  Text,
  Tooltip,
} from '@lobehub/ui';
import { useInViewport } from 'ahooks';
import {
  CloudIcon,
  CpuIcon,
  EyeOffIcon,
  GlobeIcon,
  HardDriveIcon,
  type LucideIcon,
  MemoryStickIcon,
  MoreVerticalIcon,
  ScreenShareIcon,
  Share2Icon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import { memo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import PrivateLockIcon from '@/components/PrivateLockIcon';
import UserAvatar from '@/components/UserAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import { useRemoteView } from '@/features/DeviceStreaming/useRemoteView';
import VisibilityConfirmContent from '@/features/VisibilityConfirmContent';
import { deviceService } from '@/services/device';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import {
  canOfferDeviceShare,
  getDeviceCardViewState,
  removeConfirmDescKey,
} from './deviceCardActions';
import { formatPercent, usageLevel } from './DeviceHealth/format';
import { USAGE_COLOR, useDeviceMetricSeries } from './DeviceHealth/shared';
import { currentUsage } from './DeviceHealth/viewState';
import { LOAD_HINT_SEGMENTS } from './deviceLoadHint';
import { runUnlessPinnedByFixedAgents } from './fixedAgentGuard';
import { openFixedAgentsBlockModal } from './FixedAgentsBlockModal';
import { getDeviceIcon, getPlatformLabel } from './getDeviceIcon';
import { formatManagedDeviceSpec } from './managedDeviceSpec';
import { getManagedDeviceStatus, presenceDotColor } from './managedDeviceStatus';
import { openShareDeviceModal } from './ShareDeviceModal';
import { unbindFixedAgent } from './unbindFixedAgent';
import { useCanEditDevice } from './useCanEditDevice';
import { useDeviceActivityText } from './useDeviceActivityText';
import { useDeviceCardMutations } from './useDeviceCardMutations';

const styles = createStaticStyles(({ css }) => ({
  body: css`
    padding-block: 16px;
    padding-inline: 20px;
  `,
  card: css`
    cursor: pointer;

    overflow: hidden;
    display: flex;
    flex-direction: column;

    min-width: 0;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorBgContainer};

    transition: border-color 0.15s ease;

    &:hover {
      border-color: ${cssVar.colorBorder};
    }

    &:focus-visible {
      outline: 2px solid ${cssVar.colorPrimary};
      outline-offset: 1px;
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  `,
  footer: css`
    min-height: 40px;
    margin-block-start: auto;
    padding-block: 10px;
    padding-inline: 20px;
    border-block-start: 1px solid ${cssVar.colorBorderSecondary};

    background: ${cssVar.colorFillQuaternary};
  `,
  hostname: css`
    overflow: hidden;
    flex: 0 1 auto;

    min-width: 0;

    font-family: ${cssVar.fontFamilyCode};
    font-size: 12px;
    color: ${cssVar.colorTextTertiary};
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  iconTile: css`
    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;

    width: 48px;
    height: 48px;
    border-radius: 12px;

    color: ${cssVar.colorTextSecondary};

    background: ${cssVar.colorFillTertiary};
  `,
  loadBar: css`
    display: inline-flex;
    flex: none;
    flex-direction: row;
    gap: 2px;
    align-items: center;
  `,
  loadSegment: css`
    width: 5px;
    height: 4px;
    border-radius: 1.5px;
    background: ${cssVar.colorFillSecondary};
  `,
  // Presence dot leading the footer's status text, so "online" reads as one
  // unit in the corner rather than a badge on the icon plus a label below.
  presence: css`
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  `,
}));

interface LoadMetricBarItem {
  icon: LucideIcon;
  key: 'cpu' | 'disk' | 'memory';
  label: string;
  value: number;
}

const litCountForPercent = (value: number): number =>
  value <= 0
    ? 0
    : Math.min(LOAD_HINT_SEGMENTS, Math.max(1, Math.ceil((value / 100) * LOAD_HINT_SEGMENTS)));

const HorizontalLoadBars = memo<{
  items: LoadMetricBarItem[];
  tooltip: string;
}>(({ items, tooltip }) => (
  <Tooltip title={tooltip}>
    <Flexbox
      horizontal
      align={'center'}
      aria-label={tooltip}
      gap={10}
      role={'img'}
      style={{ flex: 'none' }}
    >
      {items.map(({ icon, key, value }) => {
        const level = usageLevel(value) ?? 'normal';
        const lit = litCountForPercent(value);
        const color = USAGE_COLOR[level];
        const iconColor = level === 'normal' ? cssVar.colorTextTertiary : color;

        return (
          <Flexbox horizontal align={'center'} gap={4} key={key} style={{ flex: 'none' }}>
            <Icon icon={icon} size={ICON_SIZE.xs} style={{ color: iconColor }} />
            <span className={styles.loadBar}>
              {Array.from({ length: LOAD_HINT_SEGMENTS }, (_, i) => (
                <span
                  className={styles.loadSegment}
                  key={i}
                  style={i < lit ? { background: color } : undefined}
                />
              ))}
            </span>
          </Flexbox>
        );
      })}
    </Flexbox>
  </Tooltip>
));

HorizontalLoadBars.displayName = 'DeviceCardHorizontalLoadBars';

interface DeviceCardProps {
  device: DeviceListItem;
  /** Id fragment shown beside the name when another device shares it. */
  idFragment?: string;
  isCurrent?: boolean;
  /** Open this device's detail page. */
  onOpen: () => void;
}

const DeviceCard = memo<DeviceCardProps>(({ device, idFragment, isCurrent, onOpen }) => {
  // Cards are not virtualized; only visible online cards poll live metrics
  // (sleeping cloud hosts and offline own devices stay silent).
  const isManaged = isManagedCloudDevice(device);
  const channels = device.channels ?? [];
  const online = channels.length > 0;
  const cardRef = useRef<HTMLDivElement>(null);
  const [inViewport] = useInViewport(cardRef);
  const { data } = useDeviceMetricSeries(device.deviceId, device.scope, !!inViewport && online);
  const { t } = useTranslation('setting');
  const { t: tCommon } = useTranslation('common');
  const { t: tDevice } = useTranslation('device');
  const canEdit = useCanEditDevice()(device);
  const currentUserId = useUserStore(userProfileSelectors.userId);

  const { removeDevice, setVisibility } = useDeviceCardMutations(device.scope);

  const isFallback = device.identitySource === 'fallback';
  const managedStatus = getManagedDeviceStatus(device);
  const { displayName, hasDistinctHostname } = getDeviceCardViewState({
    device,
    managedStatus,
    online,
    usageLoading: false,
  });

  const freshUsage = online && !managedStatus ? currentUsage(data) : null;
  const freshDiskPercent = freshUsage ? (data?.points.at(-1)?.diskPercent ?? null) : null;
  const loadItems: LoadMetricBarItem[] = [];
  if (freshUsage) {
    if (freshUsage.cpuPercent !== null) {
      loadItems.push({
        icon: CpuIcon,
        key: 'cpu',
        label: t('devices.health.cpu'),
        value: freshUsage.cpuPercent,
      });
    }
    if (freshUsage.memoryPercent !== null) {
      loadItems.push({
        icon: MemoryStickIcon,
        key: 'memory',
        label: t('devices.health.memory'),
        value: freshUsage.memoryPercent,
      });
    }
    if (freshDiskPercent !== null) {
      loadItems.push({
        icon: HardDriveIcon,
        key: 'disk',
        label: t('devices.health.disk'),
        value: freshDiskPercent,
      });
    }
  }
  const loadTooltip =
    loadItems.length > 0
      ? [
          ...loadItems.map(({ label, value }) => `${label} ${formatPercent(value)}`),
          ...(freshUsage?.loadPercent !== null && freshUsage?.loadPercent !== undefined
            ? [`${t('devices.health.loadShort')} ${formatPercent(freshUsage.loadPercent)}`]
            : []),
        ].join(' · ')
      : undefined;

  // Rendered inline (not as a dot tooltip): "when was this machine last
  // reachable" is the answer needed to pick between rows, and hover can't
  // answer it for a whole list at once — nor at all on touch.
  const activityText = useDeviceActivityText(device);

  // Publish / make-private for workspace enrollments. Reuses the
  // shared visibility-confirm body so the consequences copy matches agents /
  // files.

  const handlePublish = () =>
    confirmModal({
      content: <VisibilityConfirmContent variant={'publish'} />,
      okText: t('devices.visibility.publish'),
      onOk: async () => {
        await setVisibility.mutateAsync({ deviceId: device.deviceId, visibility: 'public' });
      },
      title: t('devices.visibility.publishConfirmTitle'),
    });

  // A workspace agent pinning this device as its fixed run device blocks both
  // making it private and removing it. Look that up before the confirm, so
  // the dialog names the agents to change instead of failing on confirm.
  const unlessPinnedByFixedAgents = (
    blocked: { continueText: string; title: string },
    proceed: () => void,
  ) =>
    runUnlessPinnedByFixedAgents({
      device,
      fetchBindings: (deviceId) => deviceService.getFixedAgentBindings(deviceId),
      onBlocked: (bindings) =>
        openFixedAgentsBlockModal({
          bindings,
          continueText: blocked.continueText,
          fetchBindings: () => deviceService.getFixedAgentBindings(device.deviceId),
          onContinue: proceed,
          title: blocked.title,
          unbind: unbindFixedAgent,
        }),
      proceed,
    });

  const confirmMakePrivate = () =>
    confirmModal({
      content: <VisibilityConfirmContent variant={'makePrivate'} />,
      okButtonProps: { danger: true },
      okText: tCommon('makePrivate.confirm.ok'),
      onOk: async () => {
        await setVisibility.mutateAsync({ deviceId: device.deviceId, visibility: 'private' });
      },
      title: tCommon('makePrivate.confirm.title'),
    });

  const handleMakePrivate = () =>
    unlessPinnedByFixedAgents(
      {
        continueText: tCommon('makePrivate.confirm.ok'),
        title: t('devices.visibility.makePrivateBlockedTitle'),
      },
      confirmMakePrivate,
    );

  // Only persisted workspace rows carry a visibility to toggle — ghosts
  // (unregistered) and personal devices don't. The enroller may toggle both
  // ways; a workspace owner / admin manages a PUBLIC device with the enroller's
  // rights (`canEdit`), so they may pull it back to private — it returns to
  // the enroller's private list. The server enforces the same rule.
  const isEnroller = !!currentUserId && device.enroller?.userId === currentUserId;
  const canToggleVisibility = isEnroller || (device.visibility === 'public' && canEdit);
  const visibilityItems =
    device.scope === 'workspace' && device.registered && canToggleVisibility
      ? device.visibility === 'private'
        ? [
            {
              icon: <Icon icon={GlobeIcon} />,
              key: 'publish',
              label: t('devices.visibility.publish'),
              onClick: handlePublish,
            },
          ]
        : [
            {
              icon: <Icon icon={EyeOffIcon} />,
              key: 'makePrivate',
              label: tCommon('makePrivate'),
              onClick: handleMakePrivate,
            },
          ]
      : [];

  // Share-to-workspace entry for personal enrollments. The share
  // handshake needs a live connection to mint the workspace identity, so the
  // item stays disabled (with an explanatory desc) while the device is offline.
  const shareItems = canOfferDeviceShare(device)
    ? [
        {
          desc: online ? undefined : t('devices.share.offlineDesc'),
          disabled: !online,
          icon: <Icon icon={Share2Icon} />,
          key: 'share',
          label: t('devices.share.menu'),
          onClick: () => openShareDeviceModal(device),
        },
      ]
    : [];

  const remoteView = useRemoteView(device);
  const remoteViewItems = remoteView.visible
    ? [
        {
          icon: <Icon icon={ScreenShareIcon} />,
          key: 'remoteView',
          label: tDevice('streaming.remoteView'),
          onClick: () => void remoteView.open(),
        },
      ]
    : [];

  const confirmRemove = () =>
    confirmModal({
      content: isCurrent
        ? `${t(removeConfirmDescKey(device))}\n\n${t('devices.remove.currentSessionWarning')}`
        : t(removeConfirmDescKey(device)),
      okButtonProps: { danger: true },
      okText: t('devices.actions.remove'),
      onOk: async () => {
        await removeDevice.mutateAsync({ deviceId: device.deviceId });
      },
      title: t('devices.remove.confirm'),
    });

  const handleRemove = () =>
    unlessPinnedByFixedAgents(
      { continueText: t('devices.actions.remove'), title: t('devices.remove.blockedTitle') },
      confirmRemove,
    );

  const enrollerName =
    device.enroller?.fullName ||
    device.enroller?.username ||
    t('workspaceSetting.devices.unknownEnroller');
  const platformLabel = getPlatformLabel(device.platform, device.architecture, device.metadata);
  const managedSpecLabel = isManaged
    ? formatManagedDeviceSpec(device.managedSpec, {
        formatCores: (count) => t('devices.spec.cores', { count }),
        formatGiB: (count) => t('devices.spec.gib', { count }),
      })
    : undefined;

  return (
    <div
      className={styles.card}
      ref={cardRef}
      role={'link'}
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        // Native link keyboard semantics for the div-as-link card. Only the
        // card itself — keys inside the action menu stay with the menu.
        if (e.key === 'Enter' && e.target === e.currentTarget) {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <Flexbox className={styles.body}>
        <Flexbox horizontal align={'center'} gap={16}>
          <div className={styles.iconTile}>
            {isManaged ? (
              <Icon icon={CloudIcon} size={ICON_SIZE.xl} />
            ) : (
              getDeviceIcon(device.platform, ICON_SIZE.xl)
            )}
          </div>

          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
              <Text ellipsis fontSize={16} weight={600}>
                {displayName}
              </Text>
              {device.scope === 'workspace' && device.visibility === 'private' && (
                <PrivateLockIcon />
              )}
            </Flexbox>
            <Flexbox
              horizontal
              align={'center'}
              gap={6}
              style={{ minWidth: 0, overflow: 'hidden' }}
            >
              {platformLabel && (
                <Text fontSize={13} style={{ flex: 'none' }} type={'secondary'}>
                  {platformLabel}
                </Text>
              )}
              {deviceClientKinds(device).map((kind) => (
                <Tag key={kind} size={'small'} style={{ flex: 'none' }}>
                  {kind}
                </Tag>
              ))}
              {managedSpecLabel && (
                <Text
                  ellipsis
                  fontSize={13}
                  style={{ fontVariantNumeric: 'tabular-nums', minWidth: 0 }}
                  type={'secondary'}
                >
                  {managedSpecLabel}
                </Text>
              )}
              {!isManaged && hasDistinctHostname && device.hostname && (
                <span className={styles.hostname} title={device.hostname}>
                  {device.hostname}
                </span>
              )}
              {idFragment && (
                <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
                  #{idFragment}
                </Text>
              )}
              {isCurrent && (
                <Tag size={'small'} style={{ flex: 'none' }}>
                  {t('devices.currentBadge')}
                </Tag>
              )}
              {device.scope === 'workspace' && device.sharedFromPersonal && (
                // Member-shared machine (vs directly enrolled infra) — mirrors the
                // "Shared by {name}" tag on workspace connectors/credentials.
                <Tag size={'small'} style={{ flex: 'none' }}>
                  {t('devices.share.sharedByTag', { name: enrollerName })}
                </Tag>
              )}
              {device.scope === 'personal' && !!device.sharedWorkspaces?.length && (
                // At-a-glance "this machine also lives in N workspaces" marker;
                // the per-workspace list (and revoke) sits on the detail page.
                <Tag size={'small'} style={{ flex: 'none' }}>
                  {t('devices.share.badge', { count: device.sharedWorkspaces.length })}
                </Tag>
              )}
              {isFallback && (
                <Tooltip title={t('devices.fallbackTooltip')}>
                  <Tag icon={<Icon icon={TriangleAlertIcon} />} size={'small'}>
                    {t('devices.fallbackBadge')}
                  </Tag>
                </Tooltip>
              )}
            </Flexbox>
          </Flexbox>

          <Flexbox
            horizontal
            align={'center'}
            gap={8}
            style={{ flex: 'none' }}
            onClick={(e) => e.stopPropagation()}
          >
            {device.scope === 'workspace' && device.enroller && (
              // Enroller avatar — the at-a-glance "who put this here" answer for
              // shared workspace pools. Hidden in personal scope (always the
              // caller) and for ghost rows (no row yet).
              <Tooltip title={t('workspaceSetting.devices.enrolledBy', { name: enrollerName })}>
                <UserAvatar avatar={device.enroller.avatar} name={enrollerName} size={20} />
              </Tooltip>
            )}
            {canEdit && (
              <DropdownMenu
                placement={'bottomRight'}
                items={[
                  ...remoteViewItems,
                  ...visibilityItems,
                  ...shareItems,
                  {
                    danger: true,
                    icon: <Icon icon={Trash2Icon} />,
                    key: 'remove',
                    label: t('devices.actions.remove'),
                    onClick: handleRemove,
                  },
                ]}
              >
                <ActionIcon icon={MoreVerticalIcon} size={'small'} title={tCommon('more')} />
              </DropdownMenu>
            )}
          </Flexbox>
        </Flexbox>
      </Flexbox>

      <Flexbox
        horizontal
        align={'center'}
        className={styles.footer}
        gap={12}
        justify={'space-between'}
      >
        <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
          <span
            aria-hidden
            className={styles.presence}
            style={{ background: presenceDotColor(managedStatus, online) }}
          />
          {!isManaged && !managedStatus && online && loadItems.length > 0 ? (
            <Tooltip title={activityText}>
              <Text ellipsis fontSize={13} style={{ minWidth: 0 }} type={'secondary'}>
                {channels.length > 1
                  ? t('devices.status.onlineConnections', { count: channels.length })
                  : t('devices.status.online')}
              </Text>
            </Tooltip>
          ) : (
            <Text
              ellipsis
              fontSize={13}
              style={{ minWidth: 0 }}
              type={managedStatus === 'failed' ? 'danger' : 'secondary'}
            >
              {isManaged && !managedStatus && online
                ? t('devices.managed.status.running')
                : activityText}
            </Text>
          )}
        </Flexbox>
        {loadItems.length > 0 && loadTooltip && (
          <HorizontalLoadBars items={loadItems} tooltip={loadTooltip} />
        )}
      </Flexbox>
    </div>
  );
});

DeviceCard.displayName = 'DeviceCard';

export default DeviceCard;
