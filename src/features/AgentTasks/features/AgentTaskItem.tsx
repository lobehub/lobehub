import type { TaskStatus } from '@lobechat/types';
import { Block, ContextMenuTrigger, cssVar, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { ArchiveIcon, LockIcon } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import TaskLabelChips from '@/features/TaskLabels/TaskLabelChips';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useTaskStore } from '@/store/task';
import type { TaskListItem } from '@/store/task/slices/list/initialState';
import { useDensityTokens } from '@/styles/density';
import { isMobileSurface } from '@/utils/mobileSurface';

import { taskDetailPath } from '../shared/taskDetailPath';
import { useTaskListOriginState } from '../shared/taskListOrigin';
import { useTaskHoverPrefetch } from '../shared/useTaskHoverPrefetch';
import { formatTaskItemDate } from './formatTaskItemDate';
import { TaskAssigneeCell } from './TaskAssigneeCell';
import TaskPriorityTag from './TaskPriorityTag';
import TaskProjectChip from './TaskProjectChip';
import TaskStatusTag from './TaskStatusTag';
import TaskSubtaskProgressTag from './TaskSubtaskProgressTag';
import TaskTriggerTag from './TaskTriggerTag';
import { useTaskItemContextMenu } from './useTaskItemContextMenu';

export type TaskItemRouteScope = 'agent' | 'global';

interface TaskItemProps {
  /** Extra class on the row's surface, e.g. to hand its hover fill to a wrapper. */
  className?: string;
  /** The surface already belongs to one project, so its rows do not repeat it. */
  hideProject?: boolean;
  routeScope?: TaskItemRouteScope;
  task: TaskListItem;
  variant?: 'compact' | 'default';
}

const FLEX_MIN_WIDTH_0 = { minWidth: 0 };

const TASK_STATUS_SET = new Set<TaskStatus>([
  'backlog',
  'canceled',
  'completed',
  'failed',
  'paused',
  'running',
  'scheduled',
]);

const toTaskStatus = (status: string): TaskStatus =>
  TASK_STATUS_SET.has(status as TaskStatus) ? (status as TaskStatus) : 'backlog';

const AgentTaskItem = memo<TaskItemProps>((props) => {
  const { cardPadding, fontSize: rowFontSize, listRowHeight } = useDensityTokens();
  const { className, hideProject, task, routeScope = 'agent', variant = 'default' } = props;
  const { t, i18n } = useTranslation('common');
  const { t: tChat } = useTranslation('chat');
  const fetchTaskDetail = useTaskStore((s) => s.fetchTaskDetail);
  const taskDetail = useTaskStore((s) => s.taskDetailMap[task.id]);
  const { items: contextMenuItems, onContextMenu: handleContextMenuOpen } = useTaskItemContextMenu(
    task,
    routeScope,
  );
  const navigate = useWorkspaceAwareNavigate();
  const taskListOriginState = useTaskListOriginState();
  const hoverPrefetch = useTaskHoverPrefetch(task.id);

  const time = formatTaskItemDate(task.updatedAt || task.createdAt, {
    formatOtherYear: t('time.formatOtherYear'),
    formatThisYear: t('time.formatThisYear'),
    locale: i18n.language,
  });
  const status = toTaskStatus(task.status);
  const hasName = Boolean(task.name?.trim());

  const handleClick = useCallback(() => {
    navigate(
      taskDetailPath(
        task.identifier,
        routeScope === 'agent' ? (task.assigneeAgentId ?? undefined) : undefined,
        task.name,
      ),
      { state: taskListOriginState },
    );
  }, [navigate, routeScope, task.assigneeAgentId, task.identifier, task.name, taskListOriginState]);

  const handleRequestSubtasks = useCallback(async () => {
    const detail = await fetchTaskDetail(task.id);
    return detail.subtasks ?? [];
  }, [fetchTaskDetail, task.id]);

  const handleSubtaskClick = useCallback(
    (identifier: string, assigneeAgentId?: string, name?: string) => {
      navigate(
        taskDetailPath(identifier, routeScope === 'agent' ? assigneeAgentId : undefined, name),
        { state: taskListOriginState },
      );
    },
    [navigate, routeScope, taskListOriginState],
  );

  const scheduledBadge =
    status === 'scheduled' ? (
      <Block
        horizontal
        align={'center'}
        flex={'none'}
        height={20}
        paddingInline={8}
        style={{ borderRadius: 24 }}
        variant={'outlined'}
      >
        <Text fontSize={12} type={'secondary'}>
          {tChat('taskDetail.status.scheduled', { defaultValue: 'Scheduled' })}
        </Text>
      </Block>
    ) : null;

  const privacyBadge =
    task.visibility === 'private' ? (
      <Tooltip title={tChat('createTask.visibility.helperPrivate', { defaultValue: 'Private' })}>
        <Icon color={cssVar.colorTextDescription} icon={LockIcon} size={ICON_SIZE.xs} />
      </Tooltip>
    ) : null;

  const archivedBadge = task.archivedAt ? (
    <Tooltip title={tChat('taskList.archived')}>
      <Icon color={cssVar.colorTextDescription} icon={ArchiveIcon} size={ICON_SIZE.xs} />
    </Tooltip>
  ) : null;

  const subtaskProgressNode = (
    <TaskSubtaskProgressTag
      currentIdentifier={task.identifier}
      progress={task.subtaskProgress}
      subtasks={taskDetail?.subtasks}
      onRequestSubtasks={handleRequestSubtasks}
      onSubtaskClick={handleSubtaskClick}
    />
  );

  const titleRow = (
    <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
      <TaskPriorityTag priority={task.priority} taskIdentifier={task.id} />
      <TaskStatusTag scheduled={!!task.automationMode} status={status} taskIdentifier={task.id} />
      {privacyBadge}
      {archivedBadge}
      {hasName ? (
        <>
          <Text fontSize={rowFontSize} style={{ flex: 'none' }} type={'secondary'}>
            {task.identifier}
          </Text>
          <Text ellipsis fontSize={rowFontSize} style={{ minWidth: 0 }} weight={500}>
            {task.name}
          </Text>
        </>
      ) : (
        <Text ellipsis fontSize={rowFontSize} style={{ minWidth: 0 }} weight={500}>
          {task.identifier}
        </Text>
      )}
      {scheduledBadge}
      {subtaskProgressNode}
      <TaskLabelChips labels={task.labels} />
    </Flexbox>
  );

  const assigneeNode = <TaskAssigneeCell status={status} task={task} />;

  const projectNode = hideProject ? null : <TaskProjectChip projectId={task.projectId} />;

  const scheduleNode = task.automationMode ? (
    <TaskTriggerTag
      automationMode={task.automationMode}
      heartbeatInterval={task.heartbeatInterval}
      schedulePattern={task.schedulePattern}
      scheduleTimezone={task.scheduleTimezone}
    />
  ) : null;

  const timeNode = time ? (
    <Text
      align={'right'}
      fontSize={12}
      style={{ whiteSpace: 'nowrap', width: variant === 'compact' ? undefined : 48 }}
      type={'secondary'}
    >
      {time}
    </Text>
  ) : null;

  if (variant === 'compact') {
    return (
      <ContextMenuTrigger items={contextMenuItems} onContextMenu={handleContextMenuOpen}>
        <Block
          clickable
          className={className}
          gap={8}
          padding={cardPadding}
          variant={'borderless'}
          onClick={handleClick}
          onMouseEnter={hoverPrefetch.onMouseEnter}
          onMouseLeave={hoverPrefetch.onMouseLeave}
          onPointerDown={hoverPrefetch.onPointerDown}
        >
          <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
            <Flexbox horizontal align={'center'} flex={'none'} gap={6}>
              <Text fontSize={12} type={'secondary'}>
                {task.identifier}
              </Text>
              {archivedBadge}
            </Flexbox>
            {assigneeNode}
          </Flexbox>
          <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
            <TaskStatusTag
              scheduled={!!task.automationMode}
              status={status}
              taskIdentifier={task.id}
            />
            <Text ellipsis style={{ minWidth: 0 }} weight={500}>
              {hasName ? task.name : task.identifier}
            </Text>
            {scheduledBadge}
            {subtaskProgressNode}
          </Flexbox>
          <Flexbox horizontal align={'center'} gap={8} style={FLEX_MIN_WIDTH_0}>
            <TaskPriorityTag priority={task.priority} taskIdentifier={task.id} />
            <TaskLabelChips labels={task.labels} max={2} />
            {projectNode}
            {scheduleNode}
            {timeNode}
          </Flexbox>
        </Block>
      </ContextMenuTrigger>
    );
  }

  // A phone row has no room for the title beside every tag, so the title keeps
  // the first line to itself and the tags move to a second one.
  if (isMobileSurface()) {
    return (
      <ContextMenuTrigger items={contextMenuItems} onContextMenu={handleContextMenuOpen}>
        <Block
          clickable
          className={className}
          gap={6}
          paddingBlock={10}
          paddingInline={12}
          variant={'borderless'}
          onClick={handleClick}
          onPointerDown={hoverPrefetch.onPointerDown}
        >
          <Flexbox horizontal align={'center'} gap={8} style={FLEX_MIN_WIDTH_0}>
            <TaskPriorityTag priority={task.priority} taskIdentifier={task.id} />
            <TaskStatusTag
              scheduled={!!task.automationMode}
              status={status}
              taskIdentifier={task.id}
            />
            {privacyBadge}
            {archivedBadge}
            <Text ellipsis fontSize={rowFontSize} style={{ flex: 1, minWidth: 0 }} weight={500}>
              {hasName ? task.name : task.identifier}
            </Text>
            {assigneeNode}
          </Flexbox>
          <Flexbox horizontal align={'center'} gap={8} style={FLEX_MIN_WIDTH_0} wrap={'wrap'}>
            {hasName && (
              <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
                {task.identifier}
              </Text>
            )}
            {scheduledBadge}
            {subtaskProgressNode}
            {projectNode}
            <TaskLabelChips labels={task.labels} max={2} />
            {scheduleNode}
            {time && (
              <Text fontSize={12} style={{ whiteSpace: 'nowrap' }} type={'secondary'}>
                {time}
              </Text>
            )}
          </Flexbox>
        </Block>
      </ContextMenuTrigger>
    );
  }

  return (
    <ContextMenuTrigger items={contextMenuItems} onContextMenu={handleContextMenuOpen}>
      <Block
        clickable
        className={className}
        gap={4}
        paddingBlock={(listRowHeight - 24) / 2}
        paddingInline={12}
        variant={'borderless'}
        onClick={handleClick}
        onMouseEnter={hoverPrefetch.onMouseEnter}
        onMouseLeave={hoverPrefetch.onMouseLeave}
        onPointerDown={hoverPrefetch.onPointerDown}
      >
        <Flexbox horizontal align={'center'} gap={4} justify={'space-between'}>
          {titleRow}
          <Flexbox horizontal align={'center'} flex={'none'} gap={8}>
            {projectNode}
            {scheduleNode}
            {assigneeNode}
            {timeNode}
          </Flexbox>
        </Flexbox>
      </Block>
    </ContextMenuTrigger>
  );
});

export default AgentTaskItem;
