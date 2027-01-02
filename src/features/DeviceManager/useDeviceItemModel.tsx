'use client';

import type { DeviceListItem } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import { confirmModal, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { useInViewport } from 'ahooks';
import {
  EyeOffIcon,
  GlobeIcon,
  PauseCircleIcon,
  ScreenShareIcon,
  Share2Icon,
  Trash2Icon,
} from 'lucide-react';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import type { WorkspaceAdminCloudDeviceGovernance } from '@/business/client/hooks/useWorkspaceAdminCloudDevices';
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
import { useDeviceMetricSeries } from './DeviceHealth/shared';
import { currentUsage } from './DeviceHealth/viewState';
import { loadHint } from './deviceLoadHint';
import { formatLoadReadings } from './DeviceLoadMeter';
import { runUnlessPinnedByFixedAgents } from './fixedAgentGuard';
import { openFixedAgentsBlockModal } from './FixedAgentsBlockModal';
import { getPlatformLabel } from './getDeviceIcon';
import { formatManagedDeviceSpec } from './managedDeviceSpec';
import { getManagedDeviceStatus, presenceDotColor } from './managedDeviceStatus';
import { openShareDeviceModal } from './ShareDeviceModal';
import { unbindFixedAgent } from './unbindFixedAgent';
import { useCanEditDevice } from './useCanEditDevice';
import { useDeviceActivityText } from './useDeviceActivityText';
import { useDeviceCardMutations } from './useDeviceCardMutations';

export interface UseDeviceItemModelParams {
  adminGovernance?: WorkspaceAdminCloudDeviceGovernance;
  containerRef: RefObject<HTMLDivElement | null>;
  device: DeviceListItem;
  isCurrent?: boolean;
}

/**
 * Shared presentation state, viewport-gated health polling, and action menu
 * builder used by both `DeviceCard` and `DeviceListRow`, keeping both views
 * strictly consistent.
 */
export const useDeviceItemModel = ({
  adminGovernance,
  containerRef,
  device,
  isCurrent,
}: UseDeviceItemModelParams) => {
  const isGovernanceOnly = !!adminGovernance?.governanceOnly;
  const isManaged = isManagedCloudDevice(device);
  const channels = device.channels ?? [];
  const online = !isGovernanceOnly && channels.length > 0;
  const [inViewport] = useInViewport(containerRef);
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

  const activityText = useDeviceActivityText(device);

  const handlePublish = () =>
    confirmModal({
      content: <VisibilityConfirmContent variant={'publish'} />,
      okText: t('devices.visibility.publish'),
      onOk: async () => {
        await setVisibility.mutateAsync({ deviceId: device.deviceId, visibility: 'public' });
      },
      title: t('devices.visibility.publishConfirmTitle'),
    });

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

  const governancePhase = isGovernanceOnly ? (adminGovernance?.phase ?? device.managedPhase) : null;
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

  const showCompactOnlineStatus = !isGovernanceOnly && !isManaged && !managedStatus && online;
  const statusDotColor = isGovernanceOnly
    ? governanceDotColor
    : presenceDotColor(managedStatus, online);
  const statusDanger = isGovernanceOnly ? governancePhase === 'failed' : managedStatus === 'failed';
  const compactOnlineText =
    channels.length > 1
      ? t('devices.status.onlineConnections', { count: channels.length })
      : t('devices.status.online');
  const statusText = isGovernanceOnly
    ? governanceStatusText
    : showCompactOnlineStatus && overallLoad
      ? compactOnlineText
      : isManaged && !managedStatus && online
        ? t('devices.managed.status.running')
        : activityText;
  const statusTooltip =
    showCompactOnlineStatus && overallLoad
      ? activityText
      : !isGovernanceOnly && isManaged && !managedStatus && online
        ? activityText
        : undefined;

  return {
    activityText,
    channels,
    compactOnlineText,
    displayName,
    enrollerName,
    hasDistinctHostname,
    isFallback,
    isGovernanceOnly,
    isManaged,
    loadTooltip,
    managedSpecLabel,
    managedStatus,
    menuItems,
    online,
    overallLoad,
    platformLabel,
    statusDanger,
    statusDotColor,
    statusText,
    statusTooltip,
  };
};
