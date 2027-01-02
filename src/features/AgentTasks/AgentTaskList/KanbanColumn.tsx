import { useDndContext, useDraggable, useDroppable } from '@dnd-kit/core';
import type { TaskStatus } from '@lobechat/types';
import {
  ActionIcon,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the card's cursor and hover rules reach every node of the task item rendered inside it
  createStaticStyles,
  type DropdownItem,
  DropdownMenu,
  Icon,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { EyeOff, MoreHorizontal, Plus } from 'lucide-react';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import type { TaskKanbanGroupBy, TaskListItem } from '@/store/task/slices/list/initialState';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { createTaskModal } from '../CreateTaskModal';
import type { TaskItemRouteScope } from '../features/AgentTaskItem';
import AgentTaskItem from '../features/AgentTaskItem';
import TaskStatusIcon from '../features/TaskStatusIcon';
import {
  getKanbanColumnHeaderVariant,
  getKanbanCreateTaskModalProps,
  type KanbanColumnCreateDefaults,
} from './kanbanBoardModel';
import { KanbanCardsSkeleton, KanbanColumnHeaderSkeleton } from './KanbanSkeleton';
import type { TaskGroupMeta } from './listViewOptions';
import { kanbanColumnMarker } from './markers.stylex';
import TaskGroupLabel from './TaskGroupLabel';

export const COLUMN_WIDTH = 300;

const cardStyles = stylex.create({
  card: {
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowTertiary,
  },
  dragging: {
    visibility: 'hidden',
  },
});

/** The cursor and hover rules reach every node of the task item inside the card. */
const cardFallback = createStaticStyles(({ css, cssVar }) => ({
  card: css`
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
      ref={setNodeRef}
      {...sx(cardStyles.card, isDragging && cardStyles.dragging, cardFallback.card)}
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

const styles = stylex.create({
  // The empty-column add pill stays hidden until the column is hovered, or
  // keyboard focus lands inside it.
  action: {
    opacity: {
      'default': 0,
      ':focus-within': 1,
      [stylex.when.ancestor(':hover', kanbanColumnMarker)]: 1,
    },
    transition: 'opacity 0.2s',
  },
  addPill: {
    cursor: 'pointer',

    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    justifyContent: 'center',

    height: '36px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorder, ':hover': cssVar.colorPrimaryBorder },
    borderRadius: '999px',

    color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorPrimary },

    backgroundColor: { 'default': null, ':hover': cssVar.colorBgContainer },
    backgroundImage: { 'default': null, ':hover': 'none' },

    transition: 'border-color 0.2s, color 0.2s, background 0.2s',
  },
  body: {
    overflowY: 'auto',
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-gap'],

    paddingBlockStart: 0,
    paddingBlockEnd: '12px',
    paddingInline: '8px',
  },
  /** Carries `kanbanColumnMarker`: hovering the column reveals its add pill. */
  column: {
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,

    width: `${COLUMN_WIDTH}px`,
    maxHeight: '100%',
    borderRadius: cssVar.borderRadiusLG,

    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',

    transition: 'background 0.2s, box-shadow 0.2s',
  },
  dropActive: {
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
    boxShadow: `inset 0 0 0 1px ${cssVar.colorPrimaryBorderHover}`,
  },
  emptyText: {
    paddingBlock: '24px',
    paddingInline: densityTokens['--lobe-density-card-padding'],

    fontSize: '13px',
    color: cssVar.colorTextQuaternary,
    textAlign: 'center',
  },
  header: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',

    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInlineStart: '12px',
    paddingInlineEnd: '8px',
  },
  headerActions: {
    display: 'flex',
    gap: '2px',
    alignItems: 'center',
    marginInlineStart: 'auto',
  },
  notDroppable: {
    pointerEvents: 'none',
    opacity: 0.4,
  },
});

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
        {...stylex.props(
          styles.column,
          kanbanColumnMarker,
          showDropHighlight && styles.dropActive,
          showDisabled && styles.notDroppable,
        )}
      >
        <div {...stylex.props(styles.header)}>
          {headerVariant === 'loading' ? (
            <KanbanColumnHeaderSkeleton />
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
          <div {...stylex.props(styles.headerActions)}>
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
        <div {...stylex.props(styles.body)}>
          {loading ? (
            <KanbanCardsSkeleton />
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
              title={t('taskList.kanban.addTask')}
              {...stylex.props(styles.addPill, styles.action)}
              onClick={openCreate}
            >
              <Icon icon={Plus} size={ICON_SIZE.md} />
            </div>
          ) : (
            <div {...stylex.props(styles.emptyText)}>{t('taskList.kanban.emptyColumn')}</div>
          )}
        </div>
      </div>
    );
  },
);

export default KanbanColumn;
