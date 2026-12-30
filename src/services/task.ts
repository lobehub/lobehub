import type { TaskCompletedWindow } from '@lobechat/builtin-tool-task';
import type {
  CheckpointConfig,
  TaskAutomationMode,
  TaskInstructionSynthesis,
  TaskIntentAnalysis,
  TaskListFilter,
  TaskStatus,
} from '@lobechat/types';

import { createWorkspaceLambdaClient, lambdaClient, withLlmRelay } from '@/libs/trpc/client';
import { buildLlmExecutorDeclaration, oneShotRelay } from '@/services/llmRelay';
import { useUserStore } from '@/store/user';
import { systemAgentSelectors } from '@/store/user/selectors';

/** The `goal` system agent's provider: task intent runs on it server-side. */
const goalModelProvider = () => systemAgentSelectors.goal(useUserStore.getState()).provider;

class TaskService {
  // ── Queries ──

  find = async (id: string) => lambdaClient.task.find.query({ id });

  getDetail = async (id: string) => lambdaClient.task.detail.query({ id });

  /**
   * Read a task from a workspace other than the active one. Task identifiers
   * are only unique within a workspace, so the read is pinned to the owning
   * workspace instead of resolving against the active scope.
   */
  getDetailInWorkspace = async (id: string, workspaceId: string) =>
    createWorkspaceLambdaClient(workspaceId).task.detail.query({ id });

  list = async (params: {
    /** Keyset cursor: rows strictly after this `(orderBy timestamp, seq)` position. */
    after?: { at: Date | string; seq: number };
    assigneeAgentId?: string;
    automated?: boolean;
    /** Keep completed / canceled tasks only when closed within this window. */
    completedWithin?: TaskCompletedWindow;
    /** The Tasks page filter, applied server-side before paging. */
    filter?: TaskListFilter;
    /** Archived tasks are left out unless this is set. */
    includeArchived?: boolean;
    orderBy?: 'createdAt' | 'updatedAt';
    limit?: number;
    offset?: number;
    parentIdentifier?: string;
    parentTaskId?: string | null;
    priorities?: number[];
    projectId?: string;
    /** Attach each row's latest N runs and its `awaitingHuman` flag. */
    recentRuns?: number;
    /** Attach each row's runs started in `[from, to)` (the Tasks calendar). */
    runsBetween?: { from: Date; to: Date };
    /** "My tasks" narrowing: assigned to the caller, or created by them. */
    scope?: 'assigned' | 'created';
    statuses?: TaskStatus[];
    visibility?: 'private' | 'public';
  }) => lambdaClient.task.list.query(params);

  groupList = async (params: {
    assigneeAgentId?: string;
    automated?: boolean;
    completedWithin?: TaskCompletedWindow;
    excludeStatuses?: TaskStatus[];
    filter?: TaskListFilter;
    groupBy?: 'assignee' | 'label' | 'member' | 'priority' | 'project';
    groups?: Array<{
      key: string;
      limit?: number;
      offset?: number;
      statuses: string[];
    }>;
    includeArchived?: boolean;
    /** The label group whose labels are the columns when `groupBy` is 'label'. */
    labelGroupId?: string;
    parentTaskId?: string | null;
    projectId?: string;
    /** "My tasks" narrowing: assigned to the caller, or created by them. */
    scope?: 'assigned' | 'created';
    visibility?: 'private' | 'public';
  }) =>
    lambdaClient.task.groupList.query({
      ...params,
      // Keep `assignee`'s released hybrid API semantics for older clients.
      // This UI's Agent board deliberately opts into the agent-only contract.
      groupBy: params.groupBy === 'assignee' ? 'agent' : params.groupBy,
    });

  getSubtasks = async (id: string) => lambdaClient.task.getSubtasks.query({ id });

  getTaskTree = async (id: string) => lambdaClient.task.getTaskTree.query({ id });

  getTopics = async (id: string) => lambdaClient.task.getTopics.query({ id });

  getDependencies = async (id: string) => lambdaClient.task.getDependencies.query({ id });

  getPinnedDocuments = async (id: string) => lambdaClient.task.getPinnedDocuments.query({ id });

  getCheckpoint = async (id: string) => lambdaClient.task.getCheckpoint.query({ id });

  getReview = async (id: string) => lambdaClient.task.getReview.query({ id });

  getVerifyConfig = async (id: string) => lambdaClient.task.getVerifyConfig.query({ id });

  // ── Mutations ──

  /**
   * Read a composer draft and report what it means. A mutation on the wire
   * (it spends a model call), but it creates nothing — the caller decides
   * whether to act on the reading. A `goal` model only this device reaches is
   * relayed back to this tab (one-shot relay).
   */
  analyzeIntent = async (params: {
    context?: string;
    instruction: string;
  }): Promise<TaskIntentAnalysis> =>
    oneShotRelay.run(goalModelProvider(), (relay) =>
      lambdaClient.task.analyzeIntent.mutate(params, withLlmRelay(relay)),
    );

  /**
   * Rewrite the confirmed draft into the brief that gets executed, with the
   * user's answers folded in. Also a mutation on the wire, and also creates
   * nothing. Relayed like `analyzeIntent`.
   */
  synthesizeInstruction = async (params: {
    answers: { answer: string; question: string }[];
    context?: string;
    instruction: string;
  }): Promise<TaskInstructionSynthesis> =>
    oneShotRelay.run(goalModelProvider(), (relay) =>
      lambdaClient.task.synthesizeInstruction.mutate(params, withLlmRelay(relay)),
    );

  create = async (params: {
    assigneeAgentId?: string;
    assigneeUserId?: string;
    automationMode?: TaskAutomationMode;
    config?: Record<string, unknown>;
    createdByAgentId?: string;
    description?: string;
    editorData?: unknown;
    instruction: string;
    /** Labels attached on creation; validated before the task is written. */
    labelIds?: string[];
    name?: string;
    parentTaskId?: string;
    priority?: number;
    projectId?: string;
    schedulePattern?: string;
    scheduleTimezone?: string;
    visibility?: 'private' | 'public';
  }) => lambdaClient.task.create.mutate(params);

  updateVisibility = async (
    id: string,
    visibility: 'private' | 'public',
    options?: { takeOwnership?: boolean },
  ) => lambdaClient.task.updateVisibility.mutate({ id, visibility, ...options });

  /** File a task without a project, with all its subtasks, under `projectId`. */
  moveTreeToProject = async (id: string, projectId: string) =>
    lambdaClient.task.moveTreeToProject.mutate({ id, projectId });

  update = async (
    id: string,
    data: {
      /**
       * The agent making this change when the task tool runs in the browser
       * (client-first runtime). Attribution only — the server verifies the
       * caller can use that agent before recording it.
       */
      actorAgentId?: string;
      assigneeAgentId?: string | null;
      assigneeUserId?: string | null;
      // Automation mode; null = no automation
      automationMode?: TaskAutomationMode | null;
      config?: Record<string, unknown>;
      /** Deep-merged into `config` server-side under the row lock (vs. `config`, which replaces). */
      configPatch?: Record<string, unknown>;
      context?: Record<string, unknown>;
      description?: string;
      editorData?: unknown;
      // heartbeatInterval: periodic execution interval (seconds), controls how often the task auto-executes
      heartbeatInterval?: number;
      // heartbeatTimeout: watchdog timeout threshold (seconds), used to detect if a running task is stuck
      heartbeatTimeout?: number | null;
      instruction?: string;
      name?: string;
      parentTaskId?: string | null;
      priority?: number;
      // null takes the task out of its project
      projectId?: string | null;
      // schedulePattern: cron expression for scheduled automation (e.g. '0 9 * * *')
      schedulePattern?: string | null;
      // scheduleTimezone: IANA timezone for the cron expression (e.g. 'Asia/Shanghai')
      scheduleTimezone?: string | null;
    },
  ) => lambdaClient.task.update.mutate({ id, ...data });

  // ── Batch (list multi-select) ──
  // One request per action for the whole selection; the server answers with a
  // per-task outcome (`updated` / `skipped` / `failed`).

  batchUpdate = async (params: {
    assigneeAgentId?: string | null;
    assigneeUserId?: string | null;
    ids: string[];
    priority?: number;
  }) => lambdaClient.task.batchUpdate.mutate(params);

  batchUpdateStatus = async (
    ids: string[],
    status: 'backlog' | 'canceled' | 'completed' | 'paused',
  ) => lambdaClient.task.batchUpdateStatus.mutate({ ids, status });

  batchArchive = async (ids: string[], archived: boolean) =>
    lambdaClient.task.batchArchive.mutate({ archived, ids });

  batchDelete = async (ids: string[]) => lambdaClient.task.batchDelete.mutate({ ids });

  /** Undo of a batch status / field / archive change (the `reverts` it returned). */
  batchRevert = async (
    reverts: Parameters<typeof lambdaClient.task.batchRevert.mutate>[0]['reverts'],
  ) => lambdaClient.task.batchRevert.mutate({ reverts });

  /** Undo of a batch delete: restore the tasks from the recycle bin. */
  batchRestoreDeleted = async (ids: string[]) =>
    lambdaClient.task.batchRestoreDeleted.mutate({ ids });

  delete = async (id: string) => lambdaClient.task.delete.mutate({ id });

  archive = async (id: string, archived: boolean) =>
    lambdaClient.task.archive.mutate({ archived, id });

  clearAll = async () => lambdaClient.task.clearAll.mutate();

  updateStatus = async (
    id: string,
    status: TaskStatus,
    error?: string,
    options?: { actorAgentId?: string },
  ) =>
    lambdaClient.task.updateStatus.mutate({
      actorAgentId: options?.actorAgentId,
      error,
      id,
      status,
    });

  /** The running automation tick `operationId` had nothing to do; it settles as skipped. */
  skipRun = async (id: string, operationId: string) =>
    lambdaClient.task.skipRun.mutate({ id, operationId });

  updateStatusCascade = async (id: string, status: 'canceled' | 'completed') =>
    lambdaClient.task.updateStatusCascade.mutate({ id, status });

  run = async (
    id: string,
    params?: {
      continueTopicId?: string;
      model?: string;
      prompt?: string;
      provider?: string;
      /** Only for a run the person started with a button; never for an Agent's tool call. */
      startedByPerson?: boolean;
    },
  ) => lambdaClient.task.run.mutate({ id, ...params });

  previewSubtaskLayers = async (id: string) => lambdaClient.task.previewSubtaskLayers.query({ id });

  runReadySubtasks = async (id: string) => lambdaClient.task.runReadySubtasks.mutate({ id });

  addComment = async (
    id: string,
    content: string,
    opts?: {
      authorAgentId?: string;
      briefId?: string;
      editorData?: unknown;
      topicId?: string;
    },
  ) => lambdaClient.task.addComment.mutate({ content, id, ...opts });

  deleteComment = async (commentId: string) =>
    lambdaClient.task.deleteComment.mutate({ commentId });

  updateComment = async (commentId: string, content: string, opts?: { editorData?: unknown }) =>
    lambdaClient.task.updateComment.mutate({ commentId, content, ...opts });

  addDependency = async (
    taskId: string,
    dependsOnId: string,
    type: 'blocks' | 'relates' = 'blocks',
  ) => lambdaClient.task.addDependency.mutate({ dependsOnId, taskId, type });

  removeDependency = async (taskId: string, dependsOnId: string) =>
    lambdaClient.task.removeDependency.mutate({ dependsOnId, taskId });

  reorderSubtasks = async (id: string, order: string[]) =>
    lambdaClient.task.reorderSubtasks.mutate({ id, order });

  cancelTopic = async (topicId: string) => lambdaClient.task.cancelTopic.mutate({ topicId });

  deleteTopic = async (topicId: string) => lambdaClient.task.deleteTopic.mutate({ topicId });

  /** Resolves and checks a Channel delivery without storing it. */
  checkChannelDelivery = async (
    ...args: Parameters<typeof lambdaClient.task.checkChannelDelivery.mutate>
  ) => lambdaClient.task.checkChannelDelivery.mutate(...args);

  // Safely merges config without overwriting other config fields such as checkpoint/review
  updateConfig = async (id: string, config: Record<string, unknown>) =>
    lambdaClient.task.updateConfig.mutate({ config, id });

  updateCheckpoint = async (id: string, checkpoint: CheckpointConfig) =>
    lambdaClient.task.updateCheckpoint.mutate({ checkpoint, id });

  updateReview = async (...args: Parameters<typeof lambdaClient.task.updateReview.mutate>) =>
    lambdaClient.task.updateReview.mutate(...args);

  updateVerifyConfig = async (
    ...args: Parameters<typeof lambdaClient.task.updateVerifyConfig.mutate>
  ) => lambdaClient.task.updateVerifyConfig.mutate(...args);

  /**
   * Judge the task's output against its rubrics. The server picks the judge
   * model (the task's own judge, else the topic model), so any device provider
   * this tab runs is reason to stand by as its executor.
   */
  runReview = async (id: string, params?: { content?: string; topicId?: string }) =>
    oneShotRelay.run(
      () => buildLlmExecutorDeclaration()?.providers ?? [],
      (relay) => lambdaClient.task.runReview.mutate({ id, ...params }, withLlmRelay(relay)),
    );

  pinDocument = async (taskId: string, documentId: string, pinnedBy?: string) =>
    lambdaClient.task.pinDocument.mutate({ documentId, pinnedBy, taskId });

  unpinDocument = async (taskId: string, documentId: string) =>
    lambdaClient.task.unpinDocument.mutate({ documentId, taskId });

  // ── Brief operations ──

  resolveBrief = async (id: string, opts?: { action?: string; comment?: string }) =>
    lambdaClient.brief.resolve.mutate({ id, ...opts });

  markBriefRead = async (id: string) => lambdaClient.brief.markRead.mutate({ id });

  // ── Copy ──

  copyTaskToWorkspace = async (
    taskId: string,
    targetWorkspaceId: string | null,
    targetVisibility?: 'private' | 'public',
  ) =>
    lambdaClient.task.copyTaskToWorkspace.mutate({ targetVisibility, targetWorkspaceId, taskId });
}

export const taskService = new TaskService();
