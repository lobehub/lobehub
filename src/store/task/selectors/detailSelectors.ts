import { isHeterogeneousAgentModelId } from '@lobechat/const';
import type {
  HeterogeneousProviderConfig,
  TaskDetailData,
  TaskVerifyConfig,
} from '@lobechat/types';
import { isTaskArchiveBlocked, resolveHeterogeneousRuntimeConfig } from '@lobechat/types';

import type { SaveStatus } from '@/types/saveState';

import type { TaskStoreState } from '../initialState';

const activeTaskId = (s: TaskStoreState) => s.activeTaskId;

const activeTaskDetail = (s: TaskStoreState): TaskDetailData | undefined =>
  s.activeTaskId ? s.taskDetailMap[s.activeTaskId] : undefined;

const activeTaskDatabaseId = (s: TaskStoreState) => activeTaskDetail(s)?.id;

const taskDetailById = (ref: string) => (s: TaskStoreState) =>
  s.taskDetailMap[s.taskRefIndex?.[ref] ?? ref];

const isTaskDetailLoading = (s: TaskStoreState): boolean =>
  !s.activeTaskId || !s.taskDetailMap[s.activeTaskId];

const activeTaskName = (s: TaskStoreState) => activeTaskDetail(s)?.name;

const activeTaskStatus = (s: TaskStoreState) => activeTaskDetail(s)?.status;

const activeTaskPriority = (s: TaskStoreState) => activeTaskDetail(s)?.priority ?? 0;

const activeTaskProjectId = (s: TaskStoreState) => activeTaskDetail(s)?.projectId ?? null;

const EMPTY_LABELS: NonNullable<TaskDetailData['labels']> = [];
const activeTaskLabels = (s: TaskStoreState) => activeTaskDetail(s)?.labels ?? EMPTY_LABELS;

const activeTaskVisibility = (s: TaskStoreState): 'private' | 'public' =>
  activeTaskDetail(s)?.visibility ?? 'public';

const activeTaskCreatedByUserId = (s: TaskStoreState) => activeTaskDetail(s)?.createdByUserId;

const activeTaskArchivedAt = (s: TaskStoreState) => activeTaskDetail(s)?.archivedAt;

const isActiveTaskArchiveBlocked = (s: TaskStoreState) => {
  const detail = activeTaskDetail(s);
  if (!detail) return false;
  return isTaskArchiveBlocked({
    automationMode: detail.automationMode,
    heartbeatInterval: detail.heartbeat?.interval,
    schedulePattern: detail.schedule?.pattern,
    status: detail.status,
  });
};

const activeTaskInstruction = (s: TaskStoreState) => activeTaskDetail(s)?.instruction;

const activeTaskInstructionRevision = (s: TaskStoreState) =>
  (s.activeTaskId ? s.taskInstructionRevisionMap[s.activeTaskId] : undefined) ?? 0;

const activeTaskEditorData = (s: TaskStoreState) => activeTaskDetail(s)?.editorData;

const activeTaskFiles = (s: TaskStoreState) => activeTaskDetail(s)?.files;

const activeTaskDescription = (s: TaskStoreState) => activeTaskDetail(s)?.description;

const activeTaskAgentId = (s: TaskStoreState) => activeTaskDetail(s)?.agentId;

// Human assignee (workspace member). `detail.userId` is populated from the
// server-side `tasks.assignee_user_id` column.
const activeTaskAssigneeUserId = (s: TaskStoreState) => activeTaskDetail(s)?.userId;

// TODO: Once the frontend store switches to reading from detail.model / detail.provider returned by the backend getTaskDetail procedure
const activeTaskModel = (s: TaskStoreState) =>
  activeTaskDetail(s)?.config?.model as string | undefined;

const activeTaskProvider = (s: TaskStoreState) =>
  activeTaskDetail(s)?.config?.provider as string | undefined;

/**
 * Selects the assignee's effective external runtime settings for the next Task run.
 *
 * Use when:
 * - Rendering Task configuration in detail and portal surfaces.
 *
 * Expects:
 * - The Task assignee's provider, rather than an unrelated active chat Agent.
 *
 * Returns:
 * - Runtime, model, effort and speed with their sources; undefined for ordinary Agents.
 */
const activeTaskRuntimeConfig =
  (provider: HeterogeneousProviderConfig | undefined) => (s: TaskStoreState) => {
    if (!provider) return undefined;
    const model = activeTaskModel(s);
    // Task snapshots can identify the runtime (codex/openai) rather than its
    // native model. Match dispatch's guard before constructing a model pin.
    return resolveHeterogeneousRuntimeConfig(
      provider,
      isHeterogeneousAgentModelId(model) ? undefined : { model, provider: activeTaskProvider(s) },
    );
  };

const activeTaskSubtasks = (s: TaskStoreState) => activeTaskDetail(s)?.subtasks ?? [];

type SubtaskNode = NonNullable<TaskDetailData['subtasks']>[number];
const countSubtasks = (nodes: SubtaskNode[] = []): number =>
  nodes.reduce((total, node) => total + 1 + countSubtasks(node.children), 0);

/** Subtasks of the active task at every depth that the caller can see. */
const activeTaskSubtaskCount = (s: TaskStoreState) => countSubtasks(activeTaskDetail(s)?.subtasks);

const activeTaskDependencies = (s: TaskStoreState) => activeTaskDetail(s)?.dependencies ?? [];

const activeTaskParent = (s: TaskStoreState) => activeTaskDetail(s)?.parent;

const activeTaskGoal = (s: TaskStoreState) => activeTaskDetail(s)?.goal;

// Periodic execution interval (seconds); 0 or undefined means not configured
const activeTaskPeriodicInterval = (s: TaskStoreState) =>
  activeTaskDetail(s)?.heartbeat?.interval ?? 0;

// Automation mode: 'heartbeat' | 'schedule' | null (null = no automation)
const activeTaskAutomationMode = (s: TaskStoreState) => activeTaskDetail(s)?.automationMode ?? null;

// Schedule (cron) mode fields. pattern/timezone are columns; maxExecutions lives in config.schedule.
const activeTaskSchedulePattern = (s: TaskStoreState) =>
  activeTaskDetail(s)?.schedule?.pattern ?? null;

const activeTaskScheduleTimezone = (s: TaskStoreState) =>
  activeTaskDetail(s)?.schedule?.timezone ?? null;

const activeTaskScheduleMaxExecutions = (s: TaskStoreState) =>
  activeTaskDetail(s)?.schedule?.maxExecutions ?? null;

// `config.schedule.notifyOnSuccess`; missing = on, unless the task posts its
// results to a Channel (then the run answer already lands there, so off).
// Failures always notify.
const activeTaskScheduleNotifyOnSuccess = (s: TaskStoreState) => {
  const detail = activeTaskDetail(s);
  return detail?.schedule?.notifyOnSuccess ?? !detail?.channelDelivery;
};

const activeTaskCheckpoint = (s: TaskStoreState) => activeTaskDetail(s)?.checkpoint;

// Read the RESOLVED verify config that getTaskDetail populates via
// TaskModel.getVerifyConfig (which includes the legacy `config.review` fallback
// during migration) — not the raw `config.verify`. Reading raw config.verify
// would return undefined for a legacy review-only task, so the panel would open
// as unconfigured and the first autosave could clobber the old settings.
const activeTaskVerifyConfig = (s: TaskStoreState): TaskVerifyConfig | undefined =>
  activeTaskDetail(s)?.verify ?? undefined;

const activeTaskWorkspace = (s: TaskStoreState) => activeTaskDetail(s)?.workspace ?? [];

const activeTaskWorkspaceId = (s: TaskStoreState) => activeTaskDetail(s)?.workspaceId;

const activeTaskError = (s: TaskStoreState) => activeTaskDetail(s)?.error;

/**
 * The failure-fuse pause of the active task, gated on the live status too: a resume updates the
 * status optimistically before the detail refetch clears the server projection.
 */
const activeTaskFusePause = (s: TaskStoreState) => {
  const detail = activeTaskDetail(s);
  return detail?.status === 'paused' ? (detail.fusePause ?? null) : null;
};

/** The run waiting for a free slot, until a start or a status change moves the task on. */
const activeTaskQueuedRun = (s: TaskStoreState) => {
  const detail = activeTaskDetail(s);
  return detail?.status === 'running' ? null : (detail?.queuedRun ?? null);
};

const activeTaskTopicCount = (s: TaskStoreState) => activeTaskDetail(s)?.topicCount ?? 0;

const canRunActiveTask = (s: TaskStoreState): boolean => {
  const detail = activeTaskDetail(s);
  if (!detail) return false;
  // 'scheduled' is intentionally excluded — automation owns the next run; the
  // user can only cancel, not force an immediate run.
  return ['backlog', 'failed', 'paused', 'completed'].includes(detail.status);
};

const canPauseActiveTask = (s: TaskStoreState): boolean =>
  activeTaskDetail(s)?.status === 'running';

const canCancelActiveTask = (s: TaskStoreState): boolean => {
  const detail = activeTaskDetail(s);
  if (!detail) return false;
  return ['backlog', 'paused', 'running', 'scheduled'].includes(detail.status);
};

// Save status is keyed per task, so switching tasks reads the target task's own
// status (defaulting to 'idle') instead of a stale 'failed' from a prior task.
const taskSaveStatus = (s: TaskStoreState): SaveStatus =>
  (s.activeTaskId ? s.taskSaveStatusMap[s.activeTaskId] : undefined) ?? 'idle';

const activeTopicDrawerTopicId = (s: TaskStoreState) => s.activeTopicDrawerTopicId;

/**
 * Which agent the open run drawer talks to. A run opened from a task detail
 * inherits the task's agent; one opened from the home inbox carries its own,
 * since the topic may have no parent task.
 */
const topicDrawerAgentId = (s: TaskStoreState) =>
  s.activeTopicDrawerAgentId ?? activeTaskAgentId(s);

const topicDrawerTitle = (s: TaskStoreState) => s.activeTopicDrawerTitle;

const topicDrawerFocusRequest = (s: TaskStoreState) => s.activeTopicDrawerFocusRequest;

export const taskDetailSelectors = {
  activeTaskAgentId,
  activeTaskLabels,
  activeTaskAssigneeUserId,
  activeTaskAutomationMode,
  activeTaskCheckpoint,
  activeTaskArchivedAt,
  activeTaskCreatedByUserId,
  activeTaskDatabaseId,
  activeTaskModel,
  activeTaskDependencies,
  activeTaskDescription,
  activeTaskDetail,
  activeTaskEditorData,
  activeTaskError,
  activeTaskFiles,
  activeTaskFusePause,
  activeTaskId,
  activeTaskInstruction,
  activeTaskInstructionRevision,
  activeTaskName,
  activeTaskGoal,
  activeTaskParent,
  activeTaskPeriodicInterval,
  activeTaskPriority,
  activeTaskProjectId,
  activeTaskProvider,
  activeTaskQueuedRun,
  activeTaskRuntimeConfig,
  activeTaskScheduleMaxExecutions,
  activeTaskScheduleNotifyOnSuccess,
  activeTaskSchedulePattern,
  activeTaskScheduleTimezone,
  activeTaskStatus,
  activeTaskSubtaskCount,
  activeTaskSubtasks,
  activeTaskTopicCount,
  activeTaskVerifyConfig,
  activeTaskVisibility,
  activeTaskWorkspace,
  activeTaskWorkspaceId,
  activeTopicDrawerTopicId,
  canCancelActiveTask,
  isActiveTaskArchiveBlocked,
  canPauseActiveTask,
  canRunActiveTask,
  isTaskDetailLoading,
  taskDetailById,
  taskSaveStatus,
  topicDrawerAgentId,
  topicDrawerFocusRequest,
  topicDrawerTitle,
};
