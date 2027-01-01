'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isCodingPlanDevice, isManagedCloudDevice } from '@lobechat/types';
import { deviceClientKinds } from '@lobechat/utils/deviceLabel';
import {
  ActionIcon,
  confirmModal,
  DropdownMenu,
  Flexbox,
  Icon,
  Tag,
  Text,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useInViewport } from 'ahooks';
import {
  CloudIcon,
  EyeOffIcon,
  GaugeIcon,
  GlobeIcon,
  LockIcon,
  MoreVerticalIcon,
  PauseCircleIcon,
  ScreenShareIcon,
  Share2Icon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import { memo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { WorkspaceAdminCloudDeviceGovernance } from '@/business/client/hooks/useWorkspaceAdminCloudDevices';
import PrivateLockIcon from '@/components/PrivateLockIcon';
import UserAvatar from '@/components/UserAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import PairingTag from '@/features/DeviceStreaming/Pairing/PairingTag';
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
import { formatPercent } from './DeviceHealth/format';
import { USAGE_COLOR, useDeviceMetricSeries } from './DeviceHealth/shared';
import { litSegments } from './DeviceHealth/UsageMeter';
import { currentUsage } from './DeviceHealth/viewState';
import { type LoadHint, loadHint } from './deviceLoadHint';
import { formatLoadReadings } from './DeviceLoadMeter';
import { runUnlessPinnedByFixedAgents } from './fixedAgentGuard';
import { openFixedAgentsBlockModal } from './FixedAgentsBlockModal';
import { getDeviceIcon, getPlatformLabel } from './getDeviceIcon';
import { CodingPlanDeviceBadge } from './ManagedDeviceBadge';
import { formatManagedDeviceSpec } from './managedDeviceSpec';
import { getManagedDeviceStatus, presenceDotColor } from './managedDeviceStatus';
import { openShareDeviceModal } from './ShareDeviceModal';
import { unbindFixedAgent } from './unbindFixedAgent';
import { useCanEditDevice } from './useCanEditDevice';
import { useDeviceActivityText } from './useDeviceActivityText';
import { useDeviceCardMutations } from './useDeviceCardMutations';

const styles = stylex.create({
  body: { paddingBlock: '16px', paddingInline: '20px' },
  card: {
    cursor: 'pointer',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    minWidth: '0',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    transition: {
      'default': 'border-color 0.15s ease',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '1px' },
  },
  cardReadOnly: {
    cursor: 'default',
    borderColor: cssVar.colorBorderSecondary,
  },
  cycleUsage: {
    flex: 'none',
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
  },
  footer: {
    minHeight: '40px',
    marginBlockStart: 'auto',
    paddingBlock: '10px',
    paddingInline: '20px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  hostname: {
    overflow: 'hidden',
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: 'auto',
    minWidth: '0',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  iconTile: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '48px',
    height: '48px',
    borderRadius: '12px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  loadBar: {
    display: 'inline-flex',
    flex: 'none',
    flexDirection: 'row',
    gap: '2px',
    alignItems: 'center',
  },
  loadSegment: {
    width: '3px',
    height: '10px',
    borderRadius: '1.5px',
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  presence: { flex: 'none', width: '8px', height: '8px', borderRadius: '50%' },
});

const CARD_LOAD_SEGMENTS = 10;

const SingleLoadBar = memo<{
  hint: LoadHint;
  tooltip: string;
}>(({ hint, tooltip }) => {
  const peak = Math.max(...hint.readings.map((r) => r.value));
  const lit = litSegments(peak, CARD_LOAD_SEGMENTS);
  const color = USAGE_COLOR[hint.level];
  const iconColor = hint.level === 'normal' ? cssVar.colorTextTertiary : color;

  return (
    <Tooltip title={tooltip}>
      <Flexbox
        horizontal
        align={'center'}
        aria-label={tooltip}
        gap={6}
        role={'img'}
        style={{ flex: 'none' }}
      >
        <Icon icon={GaugeIcon} size={ICON_SIZE.xs} style={{ color: iconColor }} />
        <span {...stylex.props(styles.loadBar)}>
          {Array.from({ length: CARD_LOAD_SEGMENTS }, (_, i) => (
            <span
              className={stylex.props(styles.loadSegment).className}
              key={i}
              style={i < lit ? { background: color } : undefined}
            />
          ))}
        </span>
      </Flexbox>
    </Tooltip>
  );
});

SingleLoadBar.displayName = 'DeviceCardSingleLoadBar';

interface DeviceCardProps {
  /** Workspace admin governance metadata & limited actions for managed cloud devices. */
  adminGovernance?: WorkspaceAdminCloudDeviceGovernance;
  device: DeviceListItem;
  /** Id fragment shown beside the name when another device shares it. */
  idFragment?: string;
  isCurrent?: boolean;
  /** Open this device's detail page (omitted for admin governance-only private devices). */
  onOpen?: () => void;
}

const DeviceCard = memo<DeviceCardProps>(
  ({ adminGovernance, device, idFragment, isCurrent, onOpen }) => {
    const isGovernanceOnly = !!adminGovernance?.governanceOnly;
    // Cards are not virtualized; only visible online cards poll live metrics
    // (sleeping cloud hosts, offline own devices, and governance-only private
    // cards stay silent).
    const isManaged = isManagedCloudDevice(device);
    const channels = device.channels ?? [];
    const online = !isGovernanceOnly && channels.length > 0;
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
    const overallLoad = loadHint(freshUsage);
    const loadTooltip = overallLoad
      ? [
          formatLoadReadings(overallLoad.readings, (key) => t(key)),
          ...(freshDiskPercent !== null
            ? [`${t('devices.health.disk')} ${formatPercent(freshDiskPercent)}`]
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

    const governancePhase = isGovernanceOnly
      ? (adminGovernance?.phase ?? device.managedPhase)
      : null;
    const governanceDotColor =
      governancePhase === 'running'
        ? cssVar.colorSuccess
        : governancePhase === 'failed'
          ? cssVar.colorError
          : governancePhase === 'waking' || governancePhase === 'pending'
            ? cssVar.colorWarning
            : governancePhase === 'suspended' || governancePhase === 'suspending'
              ? cssVar.colorInfo
              : cssVar.colorTextQuaternary;
    const governanceStatusText =
      governancePhase === 'running'
        ? t('devices.managed.status.running')
        : governancePhase === 'suspended'
          ? t('devices.managed.status.sleeping')
          : governancePhase === 'waking' || governancePhase === 'pending'
            ? t('devices.managed.status.starting')
            : governancePhase === 'suspending'
              ? t('devices.managed.status.stopping')
              : governancePhase === 'deleting'
                ? t('devices.managed.status.deleting')
                : governancePhase === 'failed'
                  ? t('devices.managed.status.failed')
                  : t('devices.managed.status.sleeping');

    const adminSuspendItem =
      adminGovernance && (isGovernanceOnly || adminGovernance.canSuspend)
        ? [
            {
              disabled: !adminGovernance.canSuspend,
              icon: <Icon icon={PauseCircleIcon} />,
              key: 'adminSuspend',
              label: adminGovernance.suspendLabel,
              onClick: adminGovernance.onSuspend,
            },
          ]
        : [];

    const menuItems = isGovernanceOnly
      ? [
          ...adminSuspendItem,
          {
            danger: true,
            icon: <Icon icon={Trash2Icon} />,
            key: 'adminReclaim',
            label: adminGovernance.reclaimLabel,
            onClick: adminGovernance.onReclaim,
          },
        ]
      : canEdit
        ? [
            ...remoteViewItems,
            ...visibilityItems,
            ...adminSuspendItem,
            ...shareItems,
            {
              danger: true,
              icon: <Icon icon={Trash2Icon} />,
              key: 'remove',
              label: t('devices.actions.remove'),
              onClick: handleRemove,
            },
          ]
        : [];

    return (
      <div
        {...stylex.props(styles.card, isGovernanceOnly && styles.cardReadOnly)}
        data-governance-only={isGovernanceOnly ? 'true' : undefined}
        ref={cardRef}
        role={onOpen ? 'link' : undefined}
        tabIndex={onOpen ? 0 : undefined}
        onClick={onOpen}
        onKeyDown={
          onOpen
            ? (e) => {
                // Native link keyboard semantics for the div-as-link card. Only the
                // card itself — keys inside the action menu stay with the menu.
                if (e.key === 'Enter' && e.target === e.currentTarget) {
                  e.preventDefault();
                  onOpen();
                }
              }
            : undefined
        }
      >
        <Flexbox className={stylex.props(styles.body).className}>
          <Flexbox horizontal align={'center'} gap={16}>
            <div {...stylex.props(styles.iconTile)}>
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
              </Flexbox>
              <Flexbox
                horizontal
                align={'center'}
                gap={6}
                style={{ minWidth: 0, overflow: 'hidden' }}
              >
                {platformLabel && !isGovernanceOnly && (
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
                  <span {...stylex.props(styles.hostname)} title={device.hostname}>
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
                <PairingTag device={device} isCurrent={isCurrent} />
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
              {menuItems.length > 0 && (
                <DropdownMenu items={menuItems} placement={'bottomRight'}>
                  <ActionIcon icon={MoreVerticalIcon} size={'small'} title={tCommon('more')} />
                </DropdownMenu>
              )}
            </Flexbox>
          </Flexbox>
        </Flexbox>

        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.footer).className}
          gap={12}
          justify={'space-between'}
        >
          <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
            <span
              aria-hidden
              className={stylex.props(styles.presence).className}
              style={{
                background: isGovernanceOnly
                  ? governanceDotColor
                  : presenceDotColor(managedStatus, online),
              }}
            />
            {isGovernanceOnly ? (
              <Text
                ellipsis
                fontSize={13}
                style={{ minWidth: 0 }}
                type={governancePhase === 'failed' ? 'danger' : 'secondary'}
              >
                {governanceStatusText}
              </Text>
            ) : !isManaged && !managedStatus && online && overallLoad ? (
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
          <Flexbox horizontal align={'center'} gap={10} style={{ flex: 'none' }}>
            {adminGovernance?.cycleUsageLabel && (
              <Tooltip title={adminGovernance.cycleUsageTooltip}>
                <span {...stylex.props(styles.cycleUsage)}>{adminGovernance.cycleUsageLabel}</span>
              </Tooltip>
            )}
            {overallLoad && loadTooltip && (
              <SingleLoadBar hint={overallLoad} tooltip={loadTooltip} />
            )}
          </Flexbox>
        </Flexbox>
      </div>
    );
  },
);

DeviceCard.displayName = 'DeviceCard';

export default DeviceCard;
