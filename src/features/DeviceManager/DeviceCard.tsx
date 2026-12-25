'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import { deviceClientKinds } from '@lobechat/utils/deviceLabel';
import {
  ActionIcon,
  confirmModal,
  createStaticStyles,
  cssVar,
  cx,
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
  EyeOffIcon,
  GlobeIcon,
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
import { densityVars } from '@/styles/densityVars';

import { DeviceRunningSummaryValue } from './DeviceActivity/RunningUsers';
import {
  canOfferDeviceShare,
  getDeviceCardViewState,
  removeConfirmDescKey,
} from './deviceCardActions';
import { USAGE_COLOR, useDeviceMetricSeries } from './DeviceHealth/shared';
import UsageMeter, { UsageMeterGroup, UsageMeterSkeleton } from './DeviceHealth/UsageMeter';
import { currentUsage, latestUsageView } from './DeviceHealth/viewState';
import { loadHint } from './deviceLoadHint';
import DeviceLoadMeter, { type DeviceLoad, formatLoadReadings } from './DeviceLoadMeter';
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
    padding-block: 20px 16px;
    padding-inline: 20px;
  `,
  bodyCompact: css`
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
  // Code-font value that truncates rather than wrapping, so a deep path or a
  // long hostname keeps the info grid at one line per field.
  code: css`
    overflow: hidden;

    font-family: ${cssVar.fontFamilyCode};
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  footer: css`
    min-height: 46px;
    margin-block-start: auto;
    padding-block: ${densityVars.contentGap};
    padding-inline: 20px;
    border-block-start: 1px solid ${cssVar.colorBorderSecondary};

    background: ${cssVar.colorFillQuaternary};
  `,
  footerCompact: css`
    min-height: 40px;
    padding-block: 10px;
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
  infoGrid: css`
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: ${densityVars.sectionGap};
  `,
  infoRow: css`
    display: flex;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
  `,
  // Presence dot leading the footer's status text, so "online" reads as one
  // unit in the corner rather than a badge on the icon plus a label below.
  presence: css`
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  `,
  statusNotice: css`
    display: flex;
    flex-direction: column;
    gap: 4px;

    padding-block: 12px;
    padding-inline: 12px;
    border-radius: ${cssVar.borderRadius};

    background: ${cssVar.colorFillQuaternary};
  `,
}));

interface DeviceCardProps {
  device: DeviceListItem;
  /** Id fragment shown beside the name when another device shares it. */
  idFragment?: string;
  isCurrent?: boolean;
  /** Open this device's detail page. */
  onOpen: () => void;
}

const DeviceCard = memo<DeviceCardProps>(({ device, idFragment, isCurrent, onOpen }) => {
  // Cards are not virtualized; only visible own-device cards and running
  // managed cloud cards poll live metrics (sleeping cloud hosts stay silent).
  const isManaged = isManagedCloudDevice(device);
  const channels = device.channels ?? [];
  const online = channels.length > 0;
  const cardRef = useRef<HTMLDivElement>(null);
  const [inViewport] = useInViewport(cardRef);
  const { data, error } = useDeviceMetricSeries(
    device.deviceId,
    device.scope,
    !!inViewport && (!isManaged || online),
  );
  const { t } = useTranslation('setting');
  const { t: tCommon } = useTranslation('common');
  const { t: tDevice } = useTranslation('device');
  const canEdit = useCanEditDevice()(device);
  const currentUserId = useUserStore(userProfileSelectors.userId);

  const { removeDevice, setVisibility } = useDeviceCardMutations(device.scope);

  const isFallback = device.identitySource === 'fallback';
  const managedStatus = getManagedDeviceStatus(device);
  const usage = latestUsageView({ data, error });
  const managedLoadHint =
    isManaged && online && !managedStatus ? loadHint(currentUsage(data)) : null;
  const managedLoad: DeviceLoad | null = managedLoadHint
    ? {
        hint: managedLoadHint,
        summary: formatLoadReadings(managedLoadHint.readings, (key) => t(key)),
      }
    : null;
  const managedInlineReadings = managedLoadHint
    ? managedLoadHint.readings.filter((r) => r.metric === 'cpu' || r.metric === 'memory')
    : [];
  const managedLoadInline = managedLoadHint
    ? formatLoadReadings(
        managedInlineReadings.length > 0 ? managedInlineReadings : managedLoadHint.readings,
        (key) => t(key),
      )
    : undefined;
  const { displayName, hasDistinctHostname, healthVariant, runningTopicsReachable } =
    getDeviceCardViewState({
      device,
      managedStatus,
      online,
      usageLoading: usage.loading,
    });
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
      <Flexbox className={isManaged ? styles.bodyCompact : styles.body} gap={isManaged ? 0 : 20}>
        <Flexbox horizontal align={isManaged ? 'center' : 'flex-start'} gap={16}>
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
            <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
              {platformLabel && (
                <Text fontSize={13} type={'secondary'}>
                  {platformLabel}
                </Text>
              )}
              {deviceClientKinds(device).map((kind) => (
                <Tag key={kind} size={'small'}>
                  {kind}
                </Tag>
              ))}
              {managedSpecLabel && (
                <Text
                  fontSize={13}
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                  type={'secondary'}
                >
                  {managedSpecLabel}
                </Text>
              )}
              {idFragment && (
                <Text fontSize={12} type={'secondary'}>
                  #{idFragment}
                </Text>
              )}
              {isCurrent && <Tag size={'small'}>{t('devices.currentBadge')}</Tag>}
              {device.scope === 'workspace' && device.sharedFromPersonal && (
                // Member-shared machine (vs directly enrolled infra) — mirrors the
                // "Shared by {name}" tag on workspace connectors/credentials.
                <Tag size={'small'}>{t('devices.share.sharedByTag', { name: enrollerName })}</Tag>
              )}
              {device.scope === 'personal' && !!device.sharedWorkspaces?.length && (
                // At-a-glance "this machine also lives in N workspaces" marker;
                // the per-workspace list (and revoke) sits on the detail page.
                <Tag size={'small'}>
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

        {!isManaged &&
          (hasDistinctHostname ? (
            <div className={styles.infoGrid}>
              <Flexbox gap={4} style={{ minWidth: 0 }}>
                <Text fontSize={13} type={'secondary'}>
                  {t('devices.card.hostname')}
                </Text>
                <span className={styles.code} title={device.hostname ?? undefined}>
                  {device.hostname || '--'}
                </span>
              </Flexbox>
              <Flexbox gap={4} style={{ minWidth: 0 }}>
                <Text fontSize={13} type={'secondary'}>
                  {t('devices.card.runningTopics')}
                </Text>
                <DeviceRunningSummaryValue
                  deviceId={device.deviceId}
                  online={runningTopicsReachable}
                />
              </Flexbox>
            </div>
          ) : (
            <div className={styles.infoRow}>
              <Text fontSize={13} type={'secondary'}>
                {t('devices.card.runningTopics')}
              </Text>
              <DeviceRunningSummaryValue
                deviceId={device.deviceId}
                online={runningTopicsReachable}
              />
            </div>
          ))}

        {!isManaged &&
          (healthVariant === 'sleeping' ? (
            <div className={styles.statusNotice}>
              <Text fontSize={13} weight={500}>
                {t('devices.card.sleepingTitle')}
              </Text>
              <Text color={cssVar.colorTextTertiary} fontSize={12}>
                {t('devices.card.sleepingDesc')}
              </Text>
            </div>
          ) : healthVariant === 'offline' ? (
            <div className={styles.statusNotice}>
              <Text fontSize={13} type={'secondary'} weight={500}>
                {t('devices.card.offlineTitle')}
              </Text>
              <Text color={cssVar.colorTextTertiary} fontSize={12}>
                {t('devices.card.offlineDesc')}
              </Text>
            </div>
          ) : usage.loading || healthVariant === 'loading' ? (
            <UsageMeterGroup loading>
              <UsageMeterSkeleton />
              <UsageMeterSkeleton />
            </UsageMeterGroup>
          ) : (
            <UsageMeterGroup>
              <UsageMeter label={t('devices.card.cpuUsage')} value={usage.latest?.cpuPercent} />
              <UsageMeter
                label={t('devices.card.memoryUsage')}
                value={usage.latest?.memoryPercent}
              />
              {usage.reportsDisk && (
                <UsageMeter label={t('devices.card.diskUsage')} value={usage.latest?.diskPercent} />
              )}
            </UsageMeterGroup>
          ))}
      </Flexbox>

      <Flexbox
        horizontal
        align={'center'}
        className={cx(styles.footer, isManaged && styles.footerCompact)}
        gap={12}
        justify={'space-between'}
      >
        <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
          <span
            aria-hidden
            className={styles.presence}
            style={{ background: presenceDotColor(managedStatus, online) }}
          />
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
        </Flexbox>
        {managedLoad && managedLoadInline && (
          <Tooltip title={managedLoad.summary}>
            <Flexbox
              horizontal
              align={'center'}
              gap={6}
              style={{ flex: 'none', maxWidth: '65%', minWidth: 0 }}
            >
              <DeviceLoadMeter load={managedLoad} />
              <Text
                ellipsis
                fontSize={12}
                type={'secondary'}
                style={{
                  color:
                    managedLoad.hint.level === 'normal'
                      ? undefined
                      : USAGE_COLOR[managedLoad.hint.level],
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {managedLoadInline}
              </Text>
            </Flexbox>
          </Tooltip>
        )}
      </Flexbox>
    </div>
  );
});

DeviceCard.displayName = 'DeviceCard';

export default DeviceCard;
