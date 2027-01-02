import {
  ActionIcon,
  confirmModal,
  cssVar,
  type DropdownItem,
  DropdownMenu,
  Icon,
  toast,
} from '@lobehub/ui';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CopyIcon,
  EyeOffIcon,
  FileTextIcon,
  HashIcon,
  Link2Icon,
  MoreHorizontal,
  Trash,
  UsersIcon,
} from 'lucide-react';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useTaskTransferMenuItem } from '@/business/client/hooks/useTaskTransferMenuItem';
import { FavoriteButton, useFavoriteMenuItem } from '@/features/Favorites';
import VisibilityConfirmContent from '@/features/VisibilityConfirmContent';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { useTaskStore } from '@/store/task';
import { taskDetailSelectors } from '@/store/task/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { useHeaderActionSize } from '@/styles/density';
import { isMobileSurface } from '@/utils/mobileSurface';

import { getArchiveErrorKey } from '../features/archiveErrorKey';
import { useTaskArchiveGate } from '../features/useTaskArchiveGate';
import { useTaskListCrumbTarget } from '../shared/taskListOrigin';
import { useTaskCopyActions } from './useTaskCopyActions';
import { useTaskFavoriteTarget } from './useTaskFavoriteTarget';

const TaskDetailHeaderActions = memo(() => {
  const { t } = useTranslation(['chat', 'common']);
  const headerActionSmallSize = useHeaderActionSize(true);
  const mobile = isMobileSurface();

  const navigate = useWorkspaceAwareNavigate();
  const allTasksTarget = useTaskListCrumbTarget('/tasks');
  const activeWorkspaceId = useActiveWorkspaceId();
  const { allowed: canEditTask } = usePermission('create_content');
  const { copyContent, copyId, copyLink, hasContent, taskId } = useTaskCopyActions();
  const visibility = useTaskStore(taskDetailSelectors.activeTaskVisibility);
  const createdByUserId = useTaskStore(taskDetailSelectors.activeTaskCreatedByUserId);
  const currentUserId = useUserStore(userProfileSelectors.userId);
  const deleteTask = useTaskStore((s) => s.deleteTask);
  const archiveTask = useTaskStore((s) => s.archiveTask);
  const isArchived = !!useTaskStore(taskDetailSelectors.activeTaskArchivedAt);
  const isArchiveBlocked = useTaskStore(taskDetailSelectors.isActiveTaskArchiveBlocked);
  const checkArchive = useTaskArchiveGate();
  const { allowed: canArchive, reasonKey: archiveDeniedKey } = checkArchive({
    archiveBlocked: !isArchived && isArchiveBlocked,
  });
  const updateTaskVisibility = useTaskStore((s) => s.updateTaskVisibility);
  const transferItems = useTaskTransferMenuItem(taskId) as DropdownItem[] | null;
  const favoriteTarget = useTaskFavoriteTarget();
  const favoriteMenuItem = useFavoriteMenuItem(favoriteTarget);

  const triggerDelete = useCallback(() => {
    if (!canEditTask) return;
    if (!taskId) return;
    confirmModal({
      content: t('taskDetail.deleteConfirm.content'),
      okButtonProps: { danger: true },
      okText: t('taskDetail.deleteConfirm.ok'),
      onOk: async () => {
        await deleteTask(taskId);
        navigate(allTasksTarget.to, { escape: allTasksTarget.escape });
      },
      title: t('taskDetail.deleteConfirm.title'),
    });
  }, [canEditTask, taskId, t, deleteTask, navigate, allTasksTarget.to, allTasksTarget.escape]);

  const toggleArchive = useCallback(async () => {
    if (!taskId) return;
    if (!canArchive) {
      // Touch users get no hover tooltip, so a blocked click says why.
      if (archiveDeniedKey) toast.info(t(archiveDeniedKey));
      return;
    }
    try {
      await archiveTask(taskId, !isArchived);
    } catch (error) {
      toast.error(t(getArchiveErrorKey(error)));
      return;
    }
    toast.success(
      t(
        isArchived
          ? 'taskList.contextMenu.unarchiveSuccess'
          : 'taskList.contextMenu.archiveSuccess',
      ),
    );
  }, [archiveDeniedKey, archiveTask, canArchive, isArchived, t, taskId]);

  const triggerPublish = useCallback(() => {
    if (!canEditTask) return;
    if (!taskId) return;
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: (
        <>
          <VisibilityConfirmContent variant="publish" />
          <div style={{ marginTop: 8, opacity: 0.7 }}>
            {t('taskDetail.publishToWorkspace.confirmHint')}
          </div>
        </>
      ),
      okText: t('taskDetail.publishToWorkspace.confirmOk'),
      onOk: async () => {
        try {
          await updateTaskVisibility(taskId, 'public');
        } catch {
          // store action already surfaced a targeted toast; swallow so the
          // confirm modal doesn't bubble a second error to base-ui.
        }
      },
      title: t('taskDetail.publishToWorkspace.confirmTitle'),
    });
  }, [canEditTask, taskId, t, updateTaskVisibility]);

  // Someone else's public task can only go private as the caller's own: it is
  // taken over, which the confirmation spells out.
  const takesOver = !!currentUserId && !!createdByUserId && createdByUserId !== currentUserId;

  const triggerMakePrivate = useCallback(() => {
    if (!canEditTask) return;
    if (!taskId) return;
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: (
        <>
          <VisibilityConfirmContent variant="makePrivate" />
          {takesOver && (
            <div style={{ marginTop: 8, opacity: 0.7 }}>{t('taskDetail.takeOver.confirmHint')}</div>
          )}
        </>
      ),
      okButtonProps: { danger: true },
      okText: takesOver
        ? t('taskDetail.takeOver.confirmOk')
        : t('makePrivate.confirm.ok', { ns: 'common' }),
      onOk: async () => {
        try {
          await (takesOver
            ? updateTaskVisibility(taskId, 'private', { takeOwnership: true })
            : updateTaskVisibility(taskId, 'private'));
          toast.success(
            takesOver
              ? t('taskDetail.takeOver.success')
              : t('makePrivate.success', { ns: 'common' }),
          );
        } catch {
          // store action already surfaced a targeted toast; swallow so the
          // confirm modal doesn't bubble a second error to base-ui.
        }
      },
      title: takesOver
        ? t('taskDetail.takeOver.confirmTitle')
        : t('makePrivate.confirm.title', { ns: 'common' }),
    });
  }, [canEditTask, taskId, t, takesOver, updateTaskVisibility]);

  const archiveLabel = t(
    isArchived ? 'taskList.contextMenu.unarchive' : 'taskList.contextMenu.archive',
  );

  const menuItems = useMemo<DropdownItem[]>(() => {
    if (!taskId) return [];

    const copyItems: DropdownItem[] = [
      {
        icon: <Icon icon={HashIcon} />,
        key: 'copyId',
        label: mobile ? t('taskList.contextMenu.copyId') : t('taskList.contextMenu.copyMenu.id'),
        onClick: copyId,
      },
      {
        icon: <Icon icon={Link2Icon} />,
        key: 'copyLink',
        label: mobile
          ? t('taskList.contextMenu.copyLink')
          : t('taskList.contextMenu.copyMenu.link'),
        onClick: copyLink,
      },
      {
        disabled: !hasContent,
        icon: <Icon icon={FileTextIcon} />,
        key: 'copyContent',
        label: mobile
          ? t('taskList.contextMenu.copyContent')
          : t('taskList.contextMenu.copyMenu.content'),
        onClick: copyContent,
      },
    ];

    const baseItems: DropdownItem[] = [
      ...(mobile
        ? copyItems
        : [
            {
              children: copyItems,
              icon: <Icon icon={CopyIcon} />,
              key: 'copy',
              label: t('copy', { ns: 'common' }),
            },
          ]),
      { type: 'divider' },
      ...(favoriteMenuItem ? [favoriteMenuItem, { type: 'divider' as const }] : []),
      ...(mobile
        ? [
            {
              icon: <Icon icon={isArchived ? ArchiveRestoreIcon : ArchiveIcon} />,
              key: 'archive',
              label: archiveLabel,
              onClick: () => void toggleArchive(),
            },
          ]
        : []),
      {
        danger: true,
        disabled: !canEditTask,
        icon: <Icon icon={Trash} />,
        key: 'delete',
        label: t('delete', { ns: 'common' }),
        onClick: triggerDelete,
      },
    ];

    // Publish-to-workspace only surfaces on private tasks inside a workspace;
    // personal mode has no workspace to publish to.
    const publishItem: DropdownItem | null =
      activeWorkspaceId && visibility === 'private'
        ? {
            disabled: !canEditTask,
            icon: <Icon icon={UsersIcon} />,
            key: 'publishToWorkspace',
            label: t('taskDetail.publishToWorkspace.menuLabel'),
            onClick: triggerPublish,
          }
        : null;

    // Inverse transition: the creator pulls a published task back to private;
    // any other member takes it over as their own private task.
    const makePrivateItem: DropdownItem | null =
      activeWorkspaceId && visibility === 'public' && !!currentUserId
        ? {
            disabled: !canEditTask,
            icon: <Icon icon={EyeOffIcon} />,
            key: 'makePrivate',
            label: takesOver
              ? t('taskDetail.takeOver.menuLabel')
              : t('makePrivate', { ns: 'common' }),
            onClick: triggerMakePrivate,
          }
        : null;

    const visibilityItem = publishItem ?? makePrivateItem;

    const transferGroup =
      transferItems && transferItems.length > 0
        ? [...transferItems, ...(visibilityItem ? [visibilityItem] : [])]
        : visibilityItem
          ? [visibilityItem]
          : [];

    if (transferGroup.length === 0) return baseItems;

    // Slot the transfer group right after the copy group's divider.
    const copyGroupEnd = baseItems.findIndex((item) => item?.type === 'divider') + 1;

    return [
      ...baseItems.slice(0, copyGroupEnd),
      ...transferGroup,
      { type: 'divider' },
      ...baseItems.slice(copyGroupEnd),
    ];
  }, [
    taskId,
    favoriteMenuItem,
    copyId,
    copyLink,
    copyContent,
    hasContent,
    activeWorkspaceId,
    visibility,
    currentUserId,
    takesOver,
    t,
    triggerDelete,
    triggerPublish,
    triggerMakePrivate,
    canEditTask,
    transferItems,
    mobile,
    isArchived,
    archiveLabel,
    toggleArchive,
  ]);

  if (!taskId) return null;

  const archiveDeniedReason = archiveDeniedKey ? t(archiveDeniedKey) : undefined;

  return (
    <>
      {favoriteTarget && <FavoriteButton {...favoriteTarget} />}
      {/* A blocked archive stays enabled so hover and keyboard users can read why;
          a click only repeats the reason. Never mark it `aria-disabled`: ActionIcon styles that
          with `pointer-events: none`, which hides the reason and, when the attribute
          outlives the block, leaves the button dead until a refresh. */}
      {!mobile && (
        <ActionIcon
          aria-description={archiveDeniedReason}
          aria-label={archiveLabel}
          color={canArchive ? undefined : cssVar.colorTextDisabled}
          icon={isArchived ? ArchiveRestoreIcon : ArchiveIcon}
          size={headerActionSmallSize}
          style={canArchive ? undefined : { cursor: 'not-allowed' }}
          title={archiveDeniedReason ?? archiveLabel}
          tooltipProps={{ placement: 'bottom' }}
          onClick={() => void toggleArchive()}
        />
      )}
      <DropdownMenu items={menuItems}>
        <ActionIcon
          aria-label={t('more', { defaultValue: 'More', ns: 'common' })}
          icon={MoreHorizontal}
          size={headerActionSmallSize}
        />
      </DropdownMenu>
    </>
  );
});

export default TaskDetailHeaderActions;
