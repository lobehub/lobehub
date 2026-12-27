import type { TaskStatus } from '@lobechat/types';
import { isTaskArchiveBlocked } from '@lobechat/types';
import {
  confirmModal,
  type ContextMenuItem,
  copyToClipboard,
  cssVar,
  Icon,
  type MenuInfo,
  toast,
} from '@lobehub/ui';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BarChart3Icon,
  CircleDashedIcon,
  CopyIcon,
  HashIcon,
  Link2Icon,
  PlayIcon,
  Trash2Icon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { useTaskTransferMenuItem } from '@/business/client/hooks/useTaskTransferMenuItem';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useAppOrigin } from '@/hooks/useAppOrigin';
import { usePermission } from '@/hooks/usePermission';
import { closeContextMenu } from '@/libs/contextMenu';
import type { NativeContextMenuItem } from '@/libs/contextMenu/types';
import { useAgentStore } from '@/store/agent';
import { builtinAgentSelectors } from '@/store/agent/selectors';
import { useTaskStore } from '@/store/task';
import { isMobileSurface } from '@/utils/mobileSurface';

import { taskDetailPath } from '../shared/taskDetailPath';
import { getArchiveErrorKey } from './archiveErrorKey';
import { renderMenuExtra } from './menuExtra';
import { PRIORITY_META } from './TaskPriorityTag';
import { getTaskStatusMeta, isScheduledTask, USER_SELECTABLE_STATUSES } from './taskStatusMeta';
import { useTaskArchiveGate } from './useTaskArchiveGate';
import { useTaskStatusChange } from './useTaskStatusChange';

const PRIORITY_LEVELS = [0, 1, 2, 3, 4];

type ActiveSubmenu = 'status' | 'priority' | null;
type TaskItemRouteScope = 'agent' | 'global';

interface TaskItemContextMenu {
  items: NativeContextMenuItem[];
  onContextMenu: () => void;
}

export interface TaskContextMenuTarget {
  /** Omitted when the caller doesn't know it, which leaves the archive action out. */
  archivedAt?: Date | string | null;
  assigneeAgentId?: string | null;
  assigneeUserId?: string | null;
  automationMode?: string | null;
  heartbeatInterval?: number | null;
  id: string;
  identifier: string;
  /** Only feeds the copied link's readable slug tail. */
  name?: string | null;
  priority?: number | null;
  schedulePattern?: string | null;
  status: string;
}

const RUN_NOW_STATUSES = new Set<TaskStatus>(['backlog', 'completed']);

export interface TaskContextMenuActions {
  buildItems: (task: TaskContextMenuTarget) => NativeContextMenuItem[];
  installKeyboardHandlers: (task: TaskContextMenuTarget) => void;
}

export const useTaskContextMenuActions = (
  routeScope: TaskItemRouteScope = 'agent',
): TaskContextMenuActions => {
  const { t } = useTranslation(['chat', 'common']);

  const appOrigin = useAppOrigin();
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const { allowed: canEditTask } = usePermission('create_content');

  const changeTaskStatus = useTaskStatusChange();
  const updateTask = useTaskStore((s) => s.updateTask);
  const refreshTaskList = useTaskStore((s) => s.refreshTaskList);
  const deleteTask = useTaskStore((s) => s.deleteTask);
  const archiveTask = useTaskStore((s) => s.archiveTask);
  const checkArchive = useTaskArchiveGate();
  const runTask = useTaskStore((s) => s.runTask);
  const inboxAgentId = useAgentStore(builtinAgentSelectors.inboxAgentId);

  const cleanupRef = useRef<(() => void) | null>(null);
  const activeSubmenuRef = useRef<ActiveSubmenu>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  return useMemo<TaskContextMenuActions>(() => {
    const triggerDelete = (identifier: string) => {
      if (!canEditTask) return;
      confirmModal({
        content: t('taskDetail.deleteConfirm.content'),
        okButtonProps: { danger: true },
        okText: t('taskDetail.deleteConfirm.ok'),
        onOk: async () => {
          await deleteTask(identifier);
        },
        title: t('taskDetail.deleteConfirm.title'),
      });
    };

    const buildItems = (task: TaskContextMenuTarget): NativeContextMenuItem[] => {
      const currentStatus = task.status as TaskStatus;
      const currentPriority = task.priority ?? 0;
      const scheduled = isScheduledTask(task);

      const statusChildren = USER_SELECTABLE_STATUSES.map((status, index) => {
        const meta = getTaskStatusMeta(status, scheduled);
        const isCurrent = status === currentStatus;
        return {
          extra: renderMenuExtra(String(index + 1), isCurrent),
          icon: <Icon color={meta.color} icon={meta.icon} />,
          key: `status-${status}`,
          label: t(`taskDetail.${meta.labelKey}` as never, { defaultValue: meta.label }),
          disabled: !canEditTask,
          onClick: ({ domEvent }: MenuInfo) => {
            domEvent.stopPropagation();
            if (!canEditTask) return;
            if (status === currentStatus) return;
            void changeTaskStatus(task.id, status);
          },
        } as ContextMenuItem;
      });

      const priorityChildren = PRIORITY_LEVELS.map((level, index) => {
        const meta = PRIORITY_META[level];
        const PriorityIcon = meta.icon;
        const isUrgent = level === 1;
        const isCurrent = level === currentPriority;
        return {
          extra: renderMenuExtra(String(index + 1), isCurrent),
          icon: (
            <PriorityIcon color={isUrgent ? cssVar.orange : cssVar.colorTextSecondary} size="1em" />
          ),
          key: `priority-${level}`,
          label: t(`taskDetail.${meta.labelKey}` as never, { defaultValue: meta.label }),
          disabled: !canEditTask,
          onClick: async ({ domEvent }: MenuInfo) => {
            domEvent.stopPropagation();
            if (!canEditTask) return;
            if (level === currentPriority) return;
            await updateTask(task.id, { priority: level });
            await refreshTaskList();
          },
        } as ContextMenuItem;
      });

      const taskUrl = `${appOrigin}${buildWorkspaceAwarePath(
        taskDetailPath(
          task.identifier,
          routeScope === 'agent' ? (task.assigneeAgentId ?? undefined) : undefined,
          task.name,
        ),
        activeWorkspaceSlug,
      )}`;
      // An archived task must be restored first; the runner refuses it.
      const canRunNow = RUN_NOW_STATUSES.has(currentStatus) && !task.archivedAt;
      const isArchived = !!task.archivedAt;
      // Archived rows leave every list, so live work must stop first.
      const { allowed: canArchive, reasonKey: archiveDeniedKey } = checkArchive({
        archiveBlocked: !isArchived && isTaskArchiveBlocked(task),
      });
      const archiveItems: NativeContextMenuItem[] =
        task.archivedAt === undefined
          ? []
          : [
              { type: 'divider' },
              {
                desc: archiveDeniedKey && t(archiveDeniedKey),
                disabled: !canArchive,
                icon: <Icon icon={isArchived ? ArchiveRestoreIcon : ArchiveIcon} />,
                key: 'archive',
                label: t(
                  isArchived ? 'taskList.contextMenu.unarchive' : 'taskList.contextMenu.archive',
                ),
                onClick: async ({ domEvent }: MenuInfo) => {
                  domEvent.stopPropagation();
                  if (!canArchive) return;
                  try {
                    await archiveTask(task.id, !isArchived);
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
                },
                sfSymbol: isArchived ? 'tray.and.arrow.up' : 'archivebox',
              },
            ];

      const mobile = isMobileSurface();
      const copyItems: NativeContextMenuItem[] = [
        {
          icon: <Icon icon={HashIcon} />,
          key: 'copyId',
          label: mobile ? t('taskList.contextMenu.copyId') : t('taskList.contextMenu.copyMenu.id'),
          onClick: async ({ domEvent }: MenuInfo) => {
            domEvent.stopPropagation();
            await copyToClipboard(task.identifier);
            toast.success(t('taskList.contextMenu.copyIdSuccess'));
          },
          sfSymbol: 'number',
        },
        {
          icon: <Icon icon={Link2Icon} />,
          key: 'copyLink',
          label: mobile
            ? t('taskList.contextMenu.copyLink')
            : t('taskList.contextMenu.copyMenu.link'),
          onClick: async ({ domEvent }: MenuInfo) => {
            domEvent.stopPropagation();
            await copyToClipboard(taskUrl);
            toast.success(t('taskList.contextMenu.copyLinkSuccess'));
          },
          sfSymbol: 'link',
        },
      ];

      return [
        ...(canRunNow
          ? ([
              {
                icon: <Icon icon={PlayIcon} />,
                key: 'runNow',
                label: t('taskList.contextMenu.runNow'),
                disabled: !canEditTask,
                onClick: async ({ domEvent }: MenuInfo) => {
                  domEvent.stopPropagation();
                  if (!canEditTask) return;
                  if (!task.assigneeAgentId && !task.assigneeUserId && inboxAgentId) {
                    await updateTask(task.id, { assigneeAgentId: inboxAgentId });
                  }
                  await runTask(task.id);
                },
                sfSymbol: 'play.fill',
              },
              { type: 'divider' },
            ] satisfies NativeContextMenuItem[])
          : []),
        {
          children: statusChildren,
          disabled: !canEditTask,
          icon: <Icon icon={CircleDashedIcon} />,
          key: 'status',
          label: t('taskList.contextMenu.status'),
          onTitleMouseEnter: () => {
            activeSubmenuRef.current = 'status';
          },
        },
        {
          children: priorityChildren,
          disabled: !canEditTask,
          icon: <Icon icon={BarChart3Icon} />,
          key: 'priority',
          label: t('taskList.contextMenu.priority'),
          onTitleMouseEnter: () => {
            activeSubmenuRef.current = 'priority';
          },
        },
        { type: 'divider' },
        ...(mobile
          ? copyItems
          : [
              {
                children: copyItems,
                icon: <Icon icon={CopyIcon} />,
                key: 'copy',
                label: t('copy', { ns: 'common' }),
                sfSymbol: 'doc.on.doc' as const,
              },
            ]),
        ...archiveItems,
        { type: 'divider' },
        {
          danger: true,
          disabled: !canEditTask,
          icon: <Icon icon={Trash2Icon} />,
          key: 'delete',
          label: t('delete', { ns: 'common' }),
          onClick: ({ domEvent }: MenuInfo) => {
            domEvent.stopPropagation();
            if (!canEditTask) return;
            triggerDelete(task.id);
          },
          sfSymbol: 'trash',
        },
      ];
    };

    const installKeyboardHandlers = (task: TaskContextMenuTarget) => {
      if (!canEditTask) return;
      cleanupRef.current?.();
      activeSubmenuRef.current = null;

      const currentStatus = task.status as TaskStatus;
      const currentPriority = task.priority ?? 0;

      const cleanup = () => {
        document.removeEventListener('keydown', keyHandler, true);
        window.removeEventListener('pointerdown', pointerHandler, true);
        window.removeEventListener('contextmenu', contextHandler, true);
        cleanupRef.current = null;
        activeSubmenuRef.current = null;
      };

      const keyHandler = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          cleanup();
          return;
        }

        const num = Number.parseInt(event.key, 10);
        if (Number.isNaN(num)) return;
        const idx = num - 1;

        const openSubmenu = activeSubmenuRef.current;
        if (!openSubmenu) return;

        if (openSubmenu === 'priority') {
          if (idx < 0 || idx >= PRIORITY_LEVELS.length) return;
          event.preventDefault();
          event.stopPropagation();
          const nextLevel = PRIORITY_LEVELS[idx];
          if (nextLevel !== currentPriority) {
            void (async () => {
              await updateTask(task.id, { priority: nextLevel });
              await refreshTaskList();
            })();
          }
          closeContextMenu();
          cleanup();
          return;
        }

        if (openSubmenu === 'status') {
          if (idx < 0 || idx >= USER_SELECTABLE_STATUSES.length) return;
          event.preventDefault();
          event.stopPropagation();
          const nextStatus = USER_SELECTABLE_STATUSES[idx];
          if (nextStatus !== currentStatus) {
            void changeTaskStatus(task.id, nextStatus);
          }
          closeContextMenu();
          cleanup();
        }
      };

      const pointerHandler = () => {
        cleanup();
      };

      const contextHandler = () => {
        cleanup();
      };

      document.addEventListener('keydown', keyHandler, true);
      window.addEventListener('pointerdown', pointerHandler, true);
      window.addEventListener('contextmenu', contextHandler, true);

      cleanupRef.current = cleanup;
    };

    return { buildItems, installKeyboardHandlers };
  }, [
    canEditTask,
    t,
    appOrigin,
    activeWorkspaceSlug,
    changeTaskStatus,
    updateTask,
    refreshTaskList,
    deleteTask,
    archiveTask,
    checkArchive,
    runTask,
    inboxAgentId,
    routeScope,
  ]);
};

export const useTaskItemContextMenu = (
  task: TaskContextMenuTarget,
  routeScope?: TaskItemRouteScope,
): TaskItemContextMenu => {
  const { buildItems, installKeyboardHandlers } = useTaskContextMenuActions(routeScope);
  const transferItems = useTaskTransferMenuItem(task.id) as ContextMenuItem[] | null;
  const items = useMemo(() => {
    const base = buildItems(task);
    if (!transferItems || transferItems.length === 0) return base;

    // Insert transfer/copy entries above the final divider + delete pair so
    // they sit next to the other lifecycle actions but kept distinct from
    // in-place state changes.
    const deleteAnchor = base.findIndex(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        'key' in item &&
        (item as { key?: string }).key === 'delete',
    );
    if (deleteAnchor === -1) return [...base, ...transferItems];

    const insertAt =
      deleteAnchor > 0 &&
      base[deleteAnchor - 1] !== null &&
      typeof base[deleteAnchor - 1] === 'object' &&
      'type' in (base[deleteAnchor - 1] as object) &&
      (base[deleteAnchor - 1] as { type?: string }).type === 'divider'
        ? deleteAnchor - 1
        : deleteAnchor;

    return [
      ...base.slice(0, insertAt),
      ...transferItems,
      { type: 'divider' } as ContextMenuItem,
      ...base.slice(deleteAnchor),
    ];
  }, [buildItems, task, transferItems]);
  const onContextMenu = useCallback(
    () => installKeyboardHandlers(task),
    [installKeyboardHandlers, task],
  );
  return { items, onContextMenu };
};
