'use client';

import type { DeviceListItem } from '@lobechat/types';
import { confirmModal, Icon } from '@lobehub/ui';
import { EyeOffIcon, GlobeIcon, PauseCircleIcon, Share2Icon, Trash2Icon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { WorkspaceAdminCloudDeviceGovernance } from '@/business/client/hooks/useWorkspaceAdminCloudDevices';
import VisibilityConfirmContent from '@/features/VisibilityConfirmContent';
import { deviceService } from '@/services/device';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { canOfferDeviceShare, removeConfirmDescKey } from './deviceCardActions';
import { runUnlessPinnedByFixedAgents } from './fixedAgentGuard';
import { openFixedAgentsBlockModal } from './FixedAgentsBlockModal';
import { openShareDeviceModal } from './ShareDeviceModal';
import { unbindFixedAgent } from './unbindFixedAgent';
import { useCanEditDevice } from './useCanEditDevice';
import { useDeviceCardMutations } from './useDeviceCardMutations';

interface DeviceMenuOptions {
  adminGovernance?: WorkspaceAdminCloudDeviceGovernance;
  device: DeviceListItem;
  isCurrent?: boolean;
  online: boolean;
}

/**
 * The ⋯ menu of a device row: publish / make private, share to a workspace,
 * an admin's suspend / reclaim, and remove — each behind its confirmation.
 */
export const useDeviceMenuItems = ({
  adminGovernance,
  device,
  isCurrent,
  online,
}: DeviceMenuOptions) => {
  const { t } = useTranslation('setting');
  const { t: tCommon } = useTranslation('common');
  const canEdit = useCanEditDevice()(device);
  const currentUserId = useUserStore(userProfileSelectors.userId);
  const { removeDevice, setVisibility } = useDeviceCardMutations(device.scope);
  const isGovernanceOnly = !!adminGovernance?.governanceOnly;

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

  return menuItems;
};
