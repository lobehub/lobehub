import { useDndContext, useDraggable, useDroppable } from '@dnd-kit/core';
import type { TaskStatus } from '@lobechat/types';
import {
  ActionIcon,
  createStaticStyles,
  cx,
  type DropdownItem,
  DropdownMenu,
  Icon,
  Skeleton,
  Text,
} from '@lobehub/ui';
import { EyeOff, MoreHorizontal, Plus } from 'lucide-react';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import type { TaskKanbanGroupBy, TaskListItem } from '@/store/task/slices/list/initialState';
import { densityVars } from '@/styles/densityVars';

import { createTaskModal } from '../CreateTaskModal';
import type { TaskItemRouteScope } from '../features/AgentTaskItem';
import AgentTaskItem from '../features/AgentTaskItem';
import TaskStatusIcon from '../features/TaskStatusIcon';
import {
  getKanbanColumnHeaderVariant,
  getKanbanCreateTaskModalProps,
  type KanbanColumnCreateDefaults,
} from './kanbanBoardModel';
import type { TaskGroupMeta } from './listViewOptions';
import TaskGroupLabel from './TaskGroupLabel';
import TaskItemSkeleton from './TaskItemSkeleton';

export const COLUMN_WIDTH = 300;

const cardStyles = createStaticStyles(({ css, cssVar }) => ({
  card: css`
    border-radius: ${cssVar.borderRadiusLG};
    background: ${cssVar.colorBgElevated};
    box-shadow: ${cssVar.boxShadowTertiary};

    &,
    & * {
      cursor: default;
    }

    &:active,
    &:active * {
      cursor: grabbing;
    }

    &:hover > * {
      background: ${cssVar.colorFillQuaternary};
    }
  `,
  dragging: css`
    visibility: hidden;
  `,
}));

const DraggableTaskCard = memo<{
  hideProject?: boolean;
  routeScope?: TaskItemRouteScope;
  task: TaskListItem;
}>(({ hideProject, routeScope, task }) => {
  const { attributes, isDragging, listeners, setNodeRef } = useDraggable({
    data: { task },
    id: task.identifier,
  });

  return (
    <div
      className={cx(cardStyles.card, isDragging && cardStyles.dragging)}
      ref={setNodeRef}
      {...listeners}
      {...attributes}
    >
      <AgentTaskItem
        hideProject={hideProject}
        routeScope={routeScope}
        task={task}
        variant="compact"
      />
    </div>
  );
});

const styles = createStaticStyles(({ css, cssVar }) => ({
  // The empty-column add pill stays hidden until the column is hovered, or
  // keyboard focus lands inside it.
  action: css`
    opacity: 0;
    transition: opacity 0.2s;

    &:focus-within {
      opacity: 1;
    }
  `,
  addPill: css`
    cursor: pointer;

    display: flex;
    gap: 6px;
    align-items: center;
    justify-content: center;

    height: 36px;
    border: 1px solid ${cssVar.colorBorder};
    border-radius: 999px;

    color: ${cssVar.colorTextTertiary};

    transition:
      border-color 0.2s,
      color 0.2s,
      background 0.2s;

    &:hover {
      border-color: ${cssVar.colorPrimaryBorder};
      color: ${cssVar.colorPrimary};
      background: ${cssVar.colorBgContainer};
    }
  `,
  body: css`
    overflow-y: auto;
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: ${densityVars.gap};

    padding-block: 0 12px;
    padding-inline: 8px;
  `,
  column: css`
    display: flex;
    flex-direction: column;
    flex-shrink: 0;

    width: ${COLUMN_WIDTH}px;
    max-height: 100%;
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorFillQuaternary};

    transition:
      background 0.2s,
      box-shadow 0.2s;

    &:hover .kanban-col-action {
      opacity: 1;
    }
  `,
  dropActive: css`
    background: ${cssVar.colorFillTertiary};
    box-shadow: inset 0 0 0 1px ${cssVar.colorPrimaryBorderHover};
  `,
  emptyText: css`
    padding-block: 24px;
    padding-inline: ${densityVars.cardPadding};

    font-size: 13px;
    color: ${cssVar.colorTextQuaternary};
    text-align: center;
  `,
  header: css`
    display: flex;
    gap: 6px;
    align-items: center;

    padding-block: ${densityVars.contentGap};
    padding-inline: 12px 8px;
  `,
  headerActions: css`
    display: flex;
    gap: 2px;
    align-items: center;
    margin-inline-start: auto;
  `,
  notDroppable: css`
    pointer-events: none;
    opacity: 0.4;
  `,
}));

export const COLUMN_I18N_KEYS: Record<string, string> = {
  backlog: 'taskList.kanban.backlog',
  canceled: 'taskList.kanban.canceled',
  done: 'taskList.kanban.done',
  needsInput: 'taskList.kanban.needsInput',
  running: 'taskList.kanban.running',
};

export const COLUMN_STATUS_ICON: Record<string, TaskStatus> = {
  backlog: 'backlog',
  canceled: 'canceled',
  done: 'completed',
  needsInput: 'paused',
  running: 'running',
};

interface KanbanColumnProps {
  /** Board scope agent, inherited by tasks created from this column. */
  agentId?: string;
  columnKey: string;
  /** Offers the in-column create entry, pinning these fields on the new task. */
  createDefaults?: KanbanColumnCreateDefaults;
  droppable: boolean;
  groupBy: TaskKanbanGroupBy;
  groupMeta?: TaskGroupMeta;
  /** The board already belongs to one project, so its cards do not repeat it. */
  hideProject?: boolean;
  loading?: boolean;
  onHide?: () => void;
  projectId?: string;
  routeScope?: TaskItemRouteScope;
  tasks: TaskListItem[];
  total: number;
}

const KanbanColumn = memo<KanbanColumnProps>(
  ({
    agentId,
    columnKey,
    createDefaults,
    droppable,
    groupBy,
    groupMeta,
    hideProject,
    loading,
    onHide,
    projectId,
    routeScope,
    tasks,
    total,
  }) => {
    const { t } = useTranslation('chat');
    const { active } = useDndContext();
    const { isOver, setNodeRef } = useDroppable({
      disabled: !droppable,
      id: columnKey,
    });

    const statusIcon = COLUMN_STATUS_ICON[columnKey];
    const i18nKey = COLUMN_I18N_KEYS[columnKey];
    const label = i18nKey ? t(i18nKey as any) : t(`taskList.groupBy.${groupBy}` as any);
    const headerVariant = getKanbanColumnHeaderVariant({
      hasGroupMeta: !!groupMeta,
      loading,
    });
    const isDragActive = !!active;

    const canCreate = !!createDefaults;
    const openCreate = useCallback(() => {
      if (!createDefaults) return;
      createTaskModal(getKanbanCreateTaskModalProps(createDefaults, { agentId, projectId }));
    }, [agentId, createDefaults, projectId]);

    // Don't highlight if dragging a card that's already in this column
    const activeTask = active?.data.current?.task as TaskListItem | undefined;
    const isFromThisColumn =
      activeTask && tasks.some((task) => task.identifier === activeTask.identifier);
    const showDropHighlight = isOver && droppable && !isFromThisColumn;
    const showDisabled = isDragActive && !droppable;

    const menuItems = useMemo<DropdownItem[]>(
      () =>
        onHide
          ? [
              {
                icon: <Icon icon={EyeOff} />,
                key: 'hide',
                label: t('taskList.kanban.hideColumn'),
                onClick: onHide,
              },
            ]
          : [],
      [onHide, t],
    );

    return (
      <div
        ref={setNodeRef}
        className={cx(
          styles.column,
          showDropHighlight && styles.dropActive,
          showDisabled && styles.notDroppable,
        )}
      >
        <div className={styles.header}>
          {headerVariant === 'loading' ? (
            <>
              <Skeleton.Avatar
                shape={'square'}
                size={16}
                style={{ borderRadius: 4, flex: 'none' }}
              />
              <Skeleton height={14} style={{ minWidth: 64 }} width={64} />
              <Skeleton height={12} style={{ minWidth: 20 }} width={20} />
            </>
          ) : headerVariant === 'group' && groupMeta ? (
            <>
              <TaskGroupLabel group={groupMeta} />
              <Text fontSize={12} type={'secondary'}>
                {total}
              </Text>
            </>
          ) : (
            <>
              {statusIcon && <TaskStatusIcon size={ICON_SIZE.sm} status={statusIcon} />}
              <Text weight={500}>{label}</Text>
              <Text fontSize={12} type={'secondary'}>
                {total}
              </Text>
            </>
          )}
          <div className={cx(styles.headerActions, 'kanban-col-action')}>
            {menuItems.length > 0 && (
              <DropdownMenu items={menuItems}>
                <ActionIcon icon={MoreHorizontal} size={'small'} />
              </DropdownMenu>
            )}
            {canCreate && (
              <ActionIcon
                icon={Plus}
                size={'small'}
                title={t('taskList.kanban.addTask')}
                onClick={openCreate}
              />
            )}
          </div>
        </div>
        <div className={styles.body}>
          {loading ? (
            Array.from({ length: 3 }).map((_, index) => (
              <div className={cardStyles.card} key={`kanban-skeleton-${columnKey}-${index}`}>
                <TaskItemSkeleton variant={'compact'} />
              </div>
            ))
          ) : tasks.length > 0 ? (
            tasks.map((task) => (
              <DraggableTaskCard
                hideProject={hideProject}
                key={task.identifier}
                routeScope={routeScope}
                task={task}
              />
            ))
          ) : canCreate ? (
            <div
              className={cx(styles.addPill, styles.action, 'kanban-col-action')}
              title={t('taskList.kanban.addTask')}
              onClick={openCreate}
            >
              <Icon icon={Plus} size={ICON_SIZE.md} />
            </div>
          ) : (
            <div className={styles.emptyText}>{t('taskList.kanban.emptyColumn')}</div>
          )}
        </div>
      </div>
    );
  },
);

export default KanbanColumn;
