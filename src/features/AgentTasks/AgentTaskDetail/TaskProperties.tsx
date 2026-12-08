import type { TaskPriority, TaskStatus } from '@lobechat/types';
import { Block, cssVar, Icon, Text } from '@lobehub/ui';
import { ArchiveIcon, Stamp, TagIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { ICON_SIZE } from '@/const/iconSize';
import TaskLabelChips from '@/features/TaskLabels/TaskLabelChips';
import TaskLabelPicker from '@/features/TaskLabels/TaskLabelPicker';
import { useTaskStore } from '@/store/task';
import { taskDetailSelectors } from '@/store/task/selectors';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';
import { useInterfaceDensity } from '@/styles/density';

import AssigneeMemberSelector from '../features/AssigneeMemberSelector';
import AssigneeUserAvatar from '../features/AssigneeUserAvatar';
import ProjectSelector from '../features/ProjectSelector';
import TaskPriorityTag from '../features/TaskPriorityTag';
import TaskProjectValue from '../features/TaskProjectValue';
import TaskStatusTag from '../features/TaskStatusTag';
import TaskTriggerTag from '../features/TaskTriggerTag';
import { UnassignedAssigneeIcon } from '../features/UnassignedAssigneeIcon';
import { shouldShowMemberAssignee } from '../shared/memberAssigneeMode';
import { useUserDisplayMeta } from '../shared/useUserDisplayMeta';
import TaskDetailAssignee from './TaskDetailAssignee';
import { taskDetailLayoutStyles as styles } from './taskDetailLayoutStyles';
import TaskExecutionConfig from './TaskExecutionConfig';
import TaskModelConfig from './TaskModelConfig';
import TaskScheduleConfig from './TaskScheduleConfig';
import { useTaskAcceptanceWait } from './useTaskAcceptanceWait';

interface StatusMeta {
  labelKey: string;
}

const STATUS_META: Record<TaskStatus, StatusMeta> = {
  backlog: { labelKey: 'status.backlog' },
  canceled: { labelKey: 'status.canceled' },
  completed: { labelKey: 'status.completed' },
  failed: { labelKey: 'status.failed' },
  paused: { labelKey: 'status.paused' },
  running: { labelKey: 'status.running' },
  scheduled: { labelKey: 'status.scheduled' },
};

interface PriorityMeta {
  labelKey: string;
}

const PRIORITY_META: Record<TaskPriority, PriorityMeta> = {
  0: { labelKey: 'priority.none' },
  1: { labelKey: 'priority.urgent' },
  2: { labelKey: 'priority.high' },
  3: { labelKey: 'priority.normal' },
  4: { labelKey: 'priority.low' },
};

const LABEL_ROW_MIN_HEIGHT = { compact: 28, loose: 30 } as const;

const TaskProperties = memo(() => {
  const { t } = useTranslation(['chat', 'common']);

  const taskId = useTaskStore(taskDetailSelectors.activeTaskId);
  const status = useTaskStore(taskDetailSelectors.activeTaskStatus) as TaskStatus | undefined;
  const isArchived = !!useTaskStore(taskDetailSelectors.activeTaskArchivedAt);
  const priority = useTaskStore(taskDetailSelectors.activeTaskPriority);
  const assigneeUserId = useTaskStore(taskDetailSelectors.activeTaskAssigneeUserId);
  const createdByUserId = useTaskStore(taskDetailSelectors.activeTaskCreatedByUserId);
  const visibility = useTaskStore(taskDetailSelectors.activeTaskVisibility);
  const heartbeatInterval = useTaskStore(taskDetailSelectors.activeTaskPeriodicInterval);
  const automationMode = useTaskStore(taskDetailSelectors.activeTaskAutomationMode);
  const schedulePattern = useTaskStore(taskDetailSelectors.activeTaskSchedulePattern);
  const scheduleTimezone = useTaskStore(taskDetailSelectors.activeTaskScheduleTimezone);
  const memberMeta = useUserDisplayMeta(assigneeUserId);
  const activeWorkspaceId = useActiveWorkspaceId();
  const acceptanceWait = useTaskAcceptanceWait();
  const taskDatabaseId = useTaskStore(taskDetailSelectors.activeTaskDatabaseId);
  const labels = useTaskStore(taskDetailSelectors.activeTaskLabels);
  const setTaskLabels = useTaskStore((s) => s.setTaskLabels);
  const projectId = useTaskStore(taskDetailSelectors.activeTaskProjectId);
  const hasParent = !!useTaskStore(taskDetailSelectors.activeTaskParent);
  const subtaskCount = useTaskStore(taskDetailSelectors.activeTaskSubtaskCount);
  // The picker renders nothing while the Projects lab is off, which would leave
  // the group's title standing over an empty row.
  const enableProjects = useUserStore(labPreferSelectors.enableProjects);
  const density = useInterfaceDensity();

  if (!taskId) return null;

  const statusMeta = status ? STATUS_META[status] : STATUS_META.backlog;
  const priorityMeta = PRIORITY_META[priority as TaskPriority] ?? PRIORITY_META[0];

  return (
    <div className={styles.properties}>
      <section className={styles.propertyGroup}>
        <div className={styles.propertyGroupTitle}>{t('taskDetail.properties')}</div>
        <TaskStatusTag status={status} taskIdentifier={taskId}>
          <Block
            clickable
            horizontal
            align="center"
            className={styles.propertyItem}
            gap={8}
            variant={'borderless'}
          >
            {/* `running` covers both an executing agent and a stopped one whose
                acceptance round has yet to settle; only the first is "in progress". */}
            <span className={styles.propertyIcon}>
              {acceptanceWait ? (
                <Icon color={cssVar.colorWarning} icon={Stamp} size={ICON_SIZE.sm} />
              ) : (
                <TaskStatusTag
                  disableDropdown
                  size={ICON_SIZE.sm}
                  status={status}
                  taskIdentifier={taskId}
                />
              )}
            </span>
            <Text style={{ fontSize: 'inherit' }} weight={500}>
              {acceptanceWait
                ? t('taskDetail.status.awaitingAcceptance')
                : t(`taskDetail.${statusMeta.labelKey}` as never)}
            </Text>
          </Block>
        </TaskStatusTag>

        {/* Archived is the user's close-out on top of the status, not a status
            itself — shown read-only; the header menu restores it. */}
        {isArchived && (
          <Block
            horizontal
            align="center"
            className={styles.propertyItem}
            gap={8}
            variant={'borderless'}
          >
            <span className={styles.propertyIcon}>
              <Icon color={cssVar.colorTextTertiary} icon={ArchiveIcon} />
            </span>
            <Text style={{ color: cssVar.colorTextSecondary, fontSize: 'inherit' }} weight={500}>
              {t('taskList.archived')}
            </Text>
          </Block>
        )}
        <TaskPriorityTag priority={priority} taskIdentifier={taskId}>
          <Block
            clickable
            horizontal
            align="center"
            className={styles.propertyItem}
            gap={8}
            variant={'borderless'}
          >
            <span className={styles.propertyIcon}>
              <TaskPriorityTag
                disableDropdown
                priority={priority}
                size={ICON_SIZE.sm}
                taskIdentifier={taskId}
              />
            </span>
            <Text
              weight={priority ? 500 : undefined}
              style={{
                color: priority ? undefined : cssVar.colorTextTertiary,
                fontSize: 'inherit',
              }}
            >
              {t(`taskDetail.${priorityMeta.labelKey}` as never)}
            </Text>
          </Block>
        </TaskPriorityTag>

        {shouldShowMemberAssignee(activeWorkspaceId, assigneeUserId) && (
          <AssigneeMemberSelector
            currentUserId={assigneeUserId}
            taskCreatorId={createdByUserId}
            taskIdentifier={taskId}
            taskVisibility={visibility}
          >
            <Block
              clickable
              horizontal
              align="center"
              className={styles.propertyItem}
              gap={8}
              variant={'borderless'}
            >
              {assigneeUserId ? (
                <>
                  <AssigneeUserAvatar size={16} userId={assigneeUserId} />
                  <Text ellipsis style={{ fontSize: 'inherit', minWidth: 0 }} weight={500}>
                    {memberMeta?.title}
                  </Text>
                </>
              ) : (
                <>
                  <span className={styles.propertyIcon}>
                    <UnassignedAssigneeIcon kind={'human'} size={ICON_SIZE.sm} />
                  </span>
                  <Text style={{ color: cssVar.colorTextTertiary, fontSize: 'inherit' }}>
                    {t('taskDetail.assignee')}
                  </Text>
                </>
              )}
            </Block>
          </AssigneeMemberSelector>
        )}
        <TaskScheduleConfig>
          <Block
            clickable
            horizontal
            align="center"
            className={styles.propertyItem}
            gap={8}
            variant={'borderless'}
          >
            <TaskTriggerTag
              automationMode={automationMode}
              heartbeatInterval={heartbeatInterval}
              mode="inline"
              schedulePattern={schedulePattern}
              scheduleTimezone={scheduleTimezone}
            />
          </Block>
        </TaskScheduleConfig>
      </section>

      {/* Who runs it and how: the agent, its model and where the run lands.
          Run, stop and schedule themselves live in the status strip under the
          title. */}
      <section className={styles.propertyGroup}>
        <div className={styles.propertyGroupTitle}>{t('taskDetail.executionGroup')}</div>
        <TaskDetailAssignee />
        <TaskModelConfig />
        <TaskExecutionConfig />
      </section>

      <section className={styles.propertyGroup}>
        <div className={styles.propertyGroupTitle}>{t('taskLabel.label')}</div>
        <TaskLabelPicker
          disabled={!taskDatabaseId}
          value={labels}
          onChange={(next) => {
            if (taskDatabaseId) void setTaskLabels(taskDatabaseId, labels, next);
          }}
        >
          <Block
            clickable
            horizontal
            align="center"
            className={styles.propertyItem}
            gap={8}
            // Property rows have a fixed height; this one grows with wrapped chips
            // so a second line never overlaps the row below.
            variant={'borderless'}
            style={{
              flexWrap: 'wrap',
              height: 'auto',
              minHeight: LABEL_ROW_MIN_HEIGHT[density],
              paddingBlock: 4,
            }}
          >
            {labels.length > 0 ? (
              <TaskLabelChips wrap labels={labels} max={6} />
            ) : (
              <>
                <span className={styles.propertyIcon}>
                  <Icon color={cssVar.colorTextTertiary} icon={TagIcon} />
                </span>
                <Text style={{ color: cssVar.colorTextTertiary, fontSize: 'inherit' }}>
                  {t('taskLabel.add')}
                </Text>
              </>
            )}
          </Block>
        </TaskLabelPicker>
      </section>

      {enableProjects && (
        <section className={styles.propertyGroup}>
          <div className={styles.propertyGroupTitle}>{t('taskProject.label')}</div>
          {/* A subtask lives in its parent's project: the server refuses to split them. */}
          <ProjectSelector
            fullWidth
            disabledReason={hasParent ? t('taskProject.inheritedFromParent') : undefined}
            subtaskCount={subtaskCount}
            taskIdentifier={taskId}
            value={projectId}
          >
            <Block
              clickable
              horizontal
              align="center"
              className={styles.propertyItem}
              gap={8}
              variant={'borderless'}
            >
              <TaskProjectValue
                emptyLabel={t('taskProject.add')}
                iconSize={ICON_SIZE.md}
                projectId={projectId}
                textStyle={{ fontSize: 'inherit' }}
                weight={projectId ? 500 : undefined}
              />
            </Block>
          </ProjectSelector>
        </section>
      )}
    </div>
  );
});

export default TaskProperties;
