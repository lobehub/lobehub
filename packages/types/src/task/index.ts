import type { BriefArtifacts } from '../brief';
import type { ChatFileItem } from '../message/ui/chat';
import type { TaskChannelDelivery, TaskDeliveryContext } from './delivery';
import { readTaskChannelDelivery } from './delivery';
import type { TaskLabelRef } from './label';

export * from './archive';
export * from './delivery';
export * from './execution';
export * from './label';
export * from './listFilter';

// ── Task type aliases ──

export type TaskStatus =
  'backlog' | 'canceled' | 'completed' | 'failed' | 'paused' | 'running' | 'scheduled';

export type TaskPriority = 0 | 1 | 2 | 3 | 4;

export type TaskActivityType =
  'assignment' | 'brief' | 'comment' | 'created' | 'property' | 'topic';

/**
 * Persisted event kinds in `task_activities`. Kept as a plain union (the column
 * is `text`) so onboarding a new event — status, priority, … — is a type-only
 * change with no migration.
 */
export type TaskActivityLogType =
  'assignee_agent' | 'assignee_user' | 'automation' | 'priority' | 'status';

/**
 * Payload of a `task_activities` row: what the slot moved between.
 * Assignee events carry ids (`fromId` / `toId`); a status event carries the
 * status strings themselves (`from` / `to`).
 */
export interface TaskActivityLogPayload {
  /**
   * Who kind of party made the change, recorded at write time. The actor
   * columns are `ON DELETE SET NULL` foreign keys, so once the user or agent
   * is deleted this is the only trace that somebody — not the system — did
   * it. Absent on rows written before it was introduced; treated as system.
   */
  actorKind?: 'agent' | 'system' | 'user';
  from?: TaskActivityValue;
  fromId?: string | null;
  to?: TaskActivityValue;
  toId?: string | null;
}

/**
 * The automation columns as one logical value. Turning a schedule on rewrites
 * mode + pattern + timezone in a single save; logging each column would put
 * three lines in the feed for one decision.
 */
export interface TaskAutomationSnapshot {
  heartbeatInterval: number | null;
  /** `config.schedule.maxExecutions`; null = unlimited. Part of the schedule a user edits. */
  maxExecutions: number | null;
  mode: TaskAutomationMode | null;
  schedulePattern: string | null;
  scheduleTimezone: string | null;
}

export type TaskActivityValue = number | string | TaskAutomationSnapshot | null;

/** Which assignee slot an `assignment` activity describes. */
export type TaskAssignmentKind = 'agent' | 'member';

// null = no automation
export type TaskAutomationMode = 'heartbeat' | 'schedule';

/**
 * What triggered a given task run. Threaded from the run entry point
 * (`TaskRunnerService.runTask`) through to `onTopicComplete` so lifecycle
 * decisions can tell an ad-hoc manual "run now" apart from an automation tick.
 *
 * - `manual`    — user (or an agent tool call) invoked the run ad-hoc. Its
 *                 failure is a one-off signal and must NOT change the task's
 *                 scheduling state, nor count against the maxExecutions quota.
 * - `schedule`  — a cron `schedule` tick fired the run.
 * - `heartbeat` — a heartbeat interval tick fired the run.
 * - `goal`      — the Goal coordinator started this Work attempt.
 *                 Like `manual`, it never counts against automation quotas.
 */
export type TaskRunTrigger = 'manual' | 'schedule' | 'heartbeat' | 'goal';

/**
 * A clarifying question the intent reader wants answered before an agent
 * starts. Only raised when different answers change what gets delivered.
 */
export interface TaskIntentClarification {
  /** What concretely changes depending on the answer. */
  impact?: string;
  /** Enumerable candidate answers, offered as one-tap chips. */
  options?: string[];
  question: string;
}

/**
 * What the intent reader understood from the raw text typed into the task
 * composer. Purely advisory — nothing here is persisted until the user (or the
 * auto path, for an unambiguous request) confirms it.
 */
export interface TaskIntentAnalysis {
  clarifications: TaskIntentClarification[];
  /** How sure the reader is the brief can go to an executor as-is. */
  confidence: 'high' | 'medium' | 'low';
  /** Whether this is a single delivery or a standing goal. */
  kind: 'task' | 'goal';
  kindReason?: string;
  /** The request rewritten as a full brief, without added scope. */
  refinedInstruction: string;
  /** One sentence, addressed to the user: the outcome that was understood. */
  summary: string;
  title: string;
}

/**
 * The brief produced after the user answers, replacing the pre-answer reading.
 * A second pass is needed because the first one was written while those details
 * were still open, so it names them as gaps the answers have since closed.
 */
export interface TaskInstructionSynthesis {
  instruction: string;
  title: string;
}

// ── Config types ──

/** Stable identity with the label snapshot written to the legacy selection. */
export interface CheckpointTaskRef {
  id: string;
  identifier: string;
}

export interface CheckpointConfig {
  onAgentRequest?: boolean;
  tasks?: {
    /** Persisted identifiers for old readers; write boundaries accept TaskRefs. */
    afterIds?: string[];
    afterTasks?: CheckpointTaskRef[];
    /** Persisted identifiers for old readers; write boundaries accept TaskRefs. */
    beforeIds?: string[];
    beforeTasks?: CheckpointTaskRef[];
  };
  topic?: {
    after?: boolean;
    before?: boolean;
  };
}

/**
 * Legacy Task-level delivery-acceptance gate config persisted under
 * `tasks.config.verify`. New flows persist this policy on the Task's Acceptance;
 * this shape remains for API compatibility and lazy migration. It is *not*
 * unioned with any agent-level mount
 * (`agencyConfig.verifyRubricId`) — the task config is authoritative and never
 * field-level merged with the agent-level rubric.
 *
 * Subtasks inherit with whole-config override semantics: a subtask uses its own
 * config when present, otherwise the nearest ancestor's config in full (never a
 * field-level merge). Resolved at runtime via `TaskModel.resolveVerifyConfig`.
 */
export interface TaskVerifyConfig {
  /** Whether the verify gate runs on topic completion. */
  enabled?: boolean;
  /** Task-level cap on verify repair / re-run iterations. */
  maxIterations?: number;
  /**
   * The one-sentence acceptance requirement the user typed — the source the
   * acceptance criteria were AI-generated from. Kept so the UI can show it and
   * offer "regenerate", distinct from the resolved criteria themselves.
   */
  requirement?: string;
  /**
   * Which agent executes the verify run (the Push-model review agent). When
   * omitted, falls back to the built-in verify agent. The execution target /
   * bound device is inherited from the chosen agent's `agencyConfig`, not
   * written here.
   */
  verifierAgentId?: string;
  /** One-off ad-hoc criteria ids (references `verify_criteria.id`). */
  verifyCriteriaIds?: string[];
  /** Reuse a rubric template (references `verify_rubrics.id`). */
  verifyRubricId?: string;
}

export interface WorkspaceDocNode {
  charCount: number | null;
  createdAt: string;
  fileType: string;
  /**
   * The viewer lost access to the pinned document (e.g. it was switched back
   * to private by its owner after being pinned to a shared task). The node is
   * a tombstone — no title/metadata — and renders as a no-access placeholder.
   */
  inaccessible?: boolean;
  parentId: string | null;
  pinnedBy: string;
  sourceTaskId: string;
  sourceTaskIdentifier: string | null;
  title: string;
  updatedAt: string | null;
}

export interface WorkspaceTreeNode {
  children: WorkspaceTreeNode[];
  id: string;
}

export interface WorkspaceData {
  nodeMap: Record<string, WorkspaceDocNode>;
  tree: WorkspaceTreeNode[];
}

/**
 * Audit record of the brief-emission decision for a completed topic.
 *
 * Persisted under `taskTopics.handoff.briefDecision`. Written for *every*
 * synthesizeTopicBrief invocation (rule-conclusive and LLM-deferred alike) so
 * the emit/skip outcome is inspectable per topic.
 *
 * - source='rule' — the deterministic gate (`shouldEmitTopicBrief`) was
 *   conclusive on its own. `reason` mirrors the rule's reason string.
 * - source='llm-judge' — the rule returned 'unknown' and an LLM made the call
 *   via `chainJudgeBriefEmit`. `model` records which model voted.
 */
export interface BriefDecision {
  decidedAt: string;
  emit: boolean;
  model?: string;
  reason: string;
  source: 'rule' | 'llm-judge';
}

export interface TaskTopicHandoff {
  /**
   * Outcome of the emit-vs-skip decision for the brief on this topic. The
   * three LLM-produced fields above are agent-internal; this one is metadata
   * about the brief delivery itself, written by the lifecycle service.
   */
  briefDecision?: BriefDecision;
  /**
   * Raw output of the run, captured on completion: its last assistant message,
   * or its earlier report when that message was only a trailing remark.
   * Shown on the run card alongside the LLM-synthesized `summary` so the feed
   * surfaces the actual run output, not only the summary.
   */
  content?: string;
  keyFindings?: string[];
  nextAction?: string;
  summary?: string;
  title?: string;
}

// ── Task context (runtime state pockets stored in tasks.context JSONB) ──

/**
 * Consecutive automation-tick failures after which a recurring task stops: a
 * schedule is paused, a heartbeat is no longer re-armed. One transient upstream
 * hiccup (429 / network / upstream 500) must not stop a recurring task for
 * good; only this many in a row do. Shared so the scheduled tasks table reads
 * "stopped" off the same number the lifecycle acts on.
 */
export const TASK_AUTOMATION_FAILURE_FUSE = 3;

/**
 * Why the failure fuse stopped a scheduled task, when the failure that blew it
 * is one only the account owner can clear:
 * - `insufficientBudget`: the account has no usage left to pay for the run.
 * - `paidModelRequired`: the task's model is limited to paid plans.
 *
 * Any other failure leaves the cause unset, and the pause reads as plain
 * consecutive failures.
 */
export type TaskAutomationPauseCause = 'insufficientBudget' | 'paidModelRequired';

export interface TaskSchedulerContext {
  // Count of consecutive automation-tick 'error' reasons since the last 'done'.
  // When it hits `TASK_AUTOMATION_FAILURE_FUSE` we pause the task / stop
  // re-arming until the user resolves the urgent brief. Manual "run now"
  // failures do NOT touch this counter. A user restart resets it.
  consecutiveFailures?: number;
  /**
   * Cause of the failure that blew the schedule fuse, set when the fuse pauses
   * the task and cleared when the counter resets (a clean run or a user
   * restart). `null` once cleared.
   */
  pauseCause?: TaskAutomationPauseCause | null;
  // ISO timestamp when the latest tick was scheduled. Informational only.
  scheduledAt?: string;
  // ISO timestamp opening the current schedule window: `maxExecutions` counts
  // schedule runs since it, and the dispatcher never fires an earlier occurrence.
  scheduleStartedAt?: string;
  // QStash messageId (or LocalScheduler scheduleId) for the next tick. Used to
  // cancel when the user wants an interval change to take effect immediately.
  tickMessageId?: string;
  // Generation token carried by the currently active tick. A delivered tick
  // must match this value so a failed best-effort cancellation cannot create
  // a second heartbeat chain.
  tickToken?: string;
}

/**
 * Durable lifecycle audit trail for a task, stored under
 * `tasks.context.lifecycle`. Unlike the live `tasks.error` column — which is
 * cleared on the next successful run so the UI only shows the *current* error —
 * this pocket is append-style history that a later success does NOT wipe. It
 * exists so "the morning check silently didn't fire" is diagnosable after the
 * fact instead of being masked by a later manual success (paused tasks were
 * silently overwritten to "scheduled" with error cleared on next success).
 */
export interface TaskLifecycleAudit {
  // Monotonic lifetime count of failed runs (never reset on success).
  errorCount?: number;
  // The most recent failure, retained even after a later success clears the
  // live `error` column.
  lastError?: {
    at: string;
    message: string;
    trigger?: TaskRunTrigger;
  };
  lastPausedAt?: string;
  // When the task was last auto-paused by the failure fuse, and why.
  lastPauseReason?: string;
  // When a successful run last cleared a prior error state (recovery marker).
  lastRecoveredAt?: string;
}

// Pointer back to the agent conversation that spawned this task via the
// `createTask` tool. Captured at creation so the task lifecycle can deliver the
// handoff result back to that session once the task completes.
export interface TaskOriginContext {
  // The agent that invoked the createTask tool (the task's creator session).
  agentId?: string;
  // The assistant message that carried the createTask tool call — the tool-call
  // anchor, sourced from the runtime's `payload.parentMessageId` (NOT the source
  // user message). A later bridge can backfill the tool message under this.
  messageId?: string;
  // The operation that was running when the task was created.
  operationId?: string;
  // The tool call id of the createTask invocation. Doubles as the dedupe key
  // for the eventual result-bridge delivery.
  toolCallId?: string;
  // The topic the creator conversation lives in — the default delivery target.
  topicId?: string;
}

/**
 * A run waiting for a free concurrent-run slot, with what it was asked to do.
 * Stored on `tasks.context.queuedRun`; the task keeps its own status meanwhile.
 */
export interface TaskQueuedRun {
  additionalPluginIds?: string[];
  continueTopicId?: string;
  deviceId?: string;
  extraPrompt?: string;
  /** New with every request, so a start takes exactly the one it read. */
  id: string;
  maxSteps?: number;
  model?: string;
  provider?: string;
  /** When it began to wait (ISO). Runs start in this order. */
  queuedAt: string;
  /** The task's status while it waits; once it changes, the run is withdrawn. */
  status: TaskStatus;
  trigger: TaskRunTrigger;
  /** Who asked for the run and executes it. */
  userId: string;
}

export interface TaskContext {
  cancellation?: {
    /** The running operation that asked to cancel its own task. The lifecycle
     * cancels the task only after that operation has finished, so the request
     * never interrupts the run that made it. */
    requestedByOperationId?: string;
  };
  completion?: {
    /** The running operation that asked to complete its own task. The lifecycle
     * finalizes the task only after that operation has finished cleanly. */
    requestedByOperationId?: string;
  };
  /** How the task's Channel delivery last went (`TaskDeliveryContext`). */
  delivery?: TaskDeliveryContext;
  lifecycle?: TaskLifecycleAudit;
  origin?: TaskOriginContext;
  queuedRun?: TaskQueuedRun;
  scheduler?: TaskSchedulerContext;
  skip?: {
    /** The running operation of an automation task that judged its tick had
     * nothing to do. When that operation finishes cleanly the lifecycle settles
     * its run as `skipped` instead of `completed`: no success notification, no
     * brief, no Channel post, and it does not count against `maxExecutions`. */
    requestedByOperationId?: string;
  };
}

/** Run (`task_topics.status`) a clean automation tick lands as when its agent
 *  reported there was nothing to do this time. */
export const TASK_RUN_SKIPPED_STATUS = 'skipped';

/**
 * Whether a successful scheduled run notifies the owner, from
 * `config.schedule.notifyOnSuccess`. Missing = on when results only reach the
 * creator's Topic, off when the task has a Channel delivery (`config.delivery`)
 * because the run's answer is already posted there. An explicit value always
 * wins. Failure notifications are not affected by this switch.
 */
export const readScheduleNotifyOnSuccess = (config: unknown): boolean => {
  const notifyOnSuccess = (
    config as { schedule?: { notifyOnSuccess?: unknown } } | null | undefined
  )?.schedule?.notifyOnSuccess;
  if (typeof notifyOnSuccess === 'boolean') return notifyOnSuccess;
  return !readTaskChannelDelivery(config);
};

// ── Task list item (shared between router response and client) ──

export interface TaskParticipant {
  avatar: string | null;
  backgroundColor: string | null;
  id: string;
  title: string;
  type: 'user' | 'agent';
}

export interface TaskSubtaskProgress {
  completed: number;
  total: number;
}

export interface TaskItem {
  accessedAt: Date;
  /** Set when the user archives the task; archived tasks are hidden from lists by default. */
  archivedAt: Date | null;
  assigneeAgentId: string | null;
  assigneeUserId: string | null;
  automationMode: TaskAutomationMode | null;
  completedAt: Date | null;
  config: unknown;
  context: unknown;
  createdAt: Date;
  createdByAgentId: string | null;
  createdByUserId: string;
  currentTopicId: string | null;
  description: string | null;
  editorData: unknown;
  error: string | null;
  heartbeatInterval: number | null;
  heartbeatTimeout: number | null;
  id: string;
  identifier: string;
  instruction: string;
  /** Labels on the task, attached by task list and detail reads. */
  labels?: TaskLabelRef[];
  lastHeartbeatAt: Date | null;
  maxTopics: number | null;
  name: string | null;
  parentTaskId: string | null;
  priority: number | null;
  projectId: string | null;
  schedulePattern: string | null;
  scheduleTimezone: string | null;
  seq: number;
  sortOrder: number | null;
  startedAt: Date | null;
  status: string;
  /** Lightweight recursive descendant progress attached by task list reads. */
  subtaskProgress?: TaskSubtaskProgress;
  totalRunCost?: number | null;
  totalRunDuration?: number | null;
  totalTopics: number | null;
  updatedAt: Date;
  // 'private' tasks are only visible to their creator in workspace mode.
  // 'public' (default) tasks are visible to every workspace member.
  // The column is ignored in personal mode (no workspace).
  visibility: 'private' | 'public';
  workspaceId: string | null;
}

/**
 * One run of a task as a list row shows it: enough to draw the outcome strip
 * of a recurring task and to open the run, nothing more.
 */
export interface TaskRecentRun {
  /** When the run's topic finished; null while it is still going. */
  completedAt: Date | null;
  createdAt: Date;
  seq: number;
  /** `task_topics.status`: 'running', 'completed', 'skipped', 'failed', 'timeout', 'canceled', … */
  status: string;
  topicId: string | null;
  /** Null for runs recorded before the trigger was tracked. */
  trigger: TaskRunTrigger | null;
}

/**
 * One run of a task as the Tasks calendar places it: the run plus the short
 * note its handoff left (its title, else the first sentence of its summary).
 */
export interface TaskCalendarRun extends TaskRecentRun {
  /**
   * The agent whose topic the run wrote to. A task can be reassigned after it
   * ran, so links to the run use this, not the task's current assignee.
   */
  agentId: string | null;
  note: string | null;
}

/** Most runs a single `runsBetween` list request returns across its page. */
export const TASK_CALENDAR_MAX_RUNS = 2000;

/** Longest `runsBetween` window a list request accepts: a six-week month grid. */
export const TASK_CALENDAR_MAX_RANGE_DAYS = 42;

export type TaskListItem = TaskItem & {
  /**
   * The task has an unresolved urgent brief, so its schedule and heartbeat
   * ticks are skipped until the user answers. Only set when the list was asked
   * for `recentRuns`.
   */
  awaitingHuman?: boolean;
  participants: TaskParticipant[];
  /**
   * Runs started within the requested window, oldest first. Only set when the
   * list was asked for `runsBetween`.
   */
  rangeRuns?: TaskCalendarRun[];
  /**
   * Scheduled runs a schedule's `maxExecutions` quota still allows, counted
   * like the dispatcher counts them. Only set with `runsBetween`, and only on
   * schedules that carry a quota.
   */
  remainingScheduledRuns?: number;
  /** Latest runs, newest first. Only set when the list was asked for `recentRuns`. */
  recentRuns?: TaskRecentRun[];
};

export interface NewTask {
  accessedAt?: Date;
  archivedAt?: Date | null;
  assigneeAgentId?: string | null;
  assigneeUserId?: string | null;
  automationMode?: TaskAutomationMode | null;
  completedAt?: Date | null;
  config?: unknown;
  context?: unknown;
  createdAt?: Date;
  createdByAgentId?: string | null;
  createdByUserId: string;
  currentTopicId?: string | null;
  description?: string | null;
  editorData?: unknown;
  error?: string | null;
  heartbeatInterval?: number | null;
  heartbeatTimeout?: number | null;
  id?: string;
  identifier: string;
  instruction: string;
  lastHeartbeatAt?: Date | null;
  maxTopics?: number | null;
  name?: string | null;
  parentTaskId?: string | null;
  priority?: number | null;
  projectId?: string | null;
  schedulePattern?: string | null;
  scheduleTimezone?: string | null;
  seq: number;
  sortOrder?: number | null;
  startedAt?: Date | null;
  status?: string;
  totalTopics?: number | null;
  updatedAt?: Date;
  visibility?: 'private' | 'public';
  workspaceId?: string | null;
}

// ── Task Detail (shared across CLI, viewTask tool, task.detail router) ──

export interface TaskDetailSubtaskAssignee {
  avatar: string | null;
  backgroundColor: string | null;
  id: string;
  title: string | null;
}

export interface TaskDetailSubtaskRunningTopic {
  id: string;
  operationId?: string | null;
}

/**
 * Why the server refused to move a task into or out of a project. Sent as
 * `errorData.projectMoveRefusal` on the BAD_REQUEST, so the client can say what
 * blocks the move instead of one generic message.
 */
export type TaskProjectMoveRefusal =
  /** A dependency would link tasks in different projects. */
  | 'external_dependency'
  /** A subtask of the tree already belongs to a project. */
  | 'filed_subtask'
  /** The task already belongs to a project, so its tree cannot move as a whole. */
  | 'filed_task'
  /** The task is a subtask; it shares its parent's project. */
  | 'has_parent'
  /** Moving only this task would split it from its subtasks. */
  | 'split_subtasks';

export interface TaskDetailSubtask {
  /** ISO time the subtask was archived; null when it is not archived. */
  archivedAt?: string | null;
  assignee?: TaskDetailSubtaskAssignee | null;
  /** Human assignee (workspace member). Coexists with `assignee` (agent). */
  assigneeUserId?: string | null;
  automationMode?: TaskAutomationMode | null;
  blockedBy?: string;
  blockedById?: string;
  children?: TaskDetailSubtask[];
  /** Creator of the subtask; with `visibility`, gates who it can be assigned to. */
  createdByUserId?: string;
  heartbeat?: { interval?: number | null };
  id?: string;
  identifier: string;
  name?: string | null;
  priority?: number | null;
  runningTopic?: TaskDetailSubtaskRunningTopic | null;
  schedule?: { pattern?: string | null; timezone?: string | null };
  status: string;
  updatedAt?: string;
  visibility?: 'private' | 'public';
}

export interface TaskDetailWorkspaceNode {
  children?: TaskDetailWorkspaceNode[];
  createdAt?: string;
  documentId: string;
  fileType?: string;
  /**
   * The viewer lost access to the pinned document (switched back to private
   * by its owner). Tombstone node — render a no-access placeholder.
   */
  inaccessible?: boolean;
  size?: number | null;
  sourceTaskId?: string;
  sourceTaskIdentifier?: string | null;
  title?: string;
}

export interface TaskDetailActivityAuthor {
  avatar?: string | null;
  id: string;
  name?: string | null;
  type: 'agent' | 'user';
  /**
   * The id is recorded but no live row backs it — deleted, or owned by someone
   * else and filtered out of this viewer's scope. Distinct from a resolved row
   * whose display name happens to be empty, and from no author at all (which
   * means the system acted). Collapsing the three misattributes history.
   */
  unresolved?: boolean;
}

export interface TaskDetailActivityAgent {
  avatar: string | null;
  backgroundColor: string | null;
  id: string;
  /** Personal name; renderers resolve the label with `agentDisplayName(agent, fallback)`. */
  name?: string | null;
  title: string | null;
}

export interface TaskDetailActivity {
  actions?: unknown;
  /** Brief-only: avatar of the agent that produced this brief; `null` when the agent is unknown or has been deleted. */
  agent?: TaskDetailActivityAgent | null;
  agentId?: string | null;
  artifacts?: BriefArtifacts | null;
  /**
   * Assignment-only: which assignee slot changed and what it moved between.
   * `null` on either side means "unassigned"; `author` carries who made the
   * change.
   */
  assignment?: {
    from?: TaskDetailActivityAuthor | null;
    kind: TaskAssignmentKind;
    to?: TaskDetailActivityAuthor | null;
  };
  author?: TaskDetailActivityAuthor;
  briefType?: string;
  /**
   * Topic-only: ISO timestamp when the topic run terminated (any of
   * completed / skipped / failed / canceled / timeout). Pair with `time` (start) to
   * compute elapsed duration.
   */
  completedAt?: string;
  content?: string;
  /** Topic-only: denormalized total run cost in USD. */
  cost?: number | null;
  createdAt?: string;
  cronJobId?: string | null;
  /** Comment-only: rich Lexical JSON state. When present, supersedes `content` for rendering. */
  editorData?: unknown;
  /** Comment-only: files attached to this comment for rendering in the UI. */
  files?: ChatFileItem[];
  id?: string;
  /**
   * Topic-only: persisted Gateway operation ID for the task topic, sourced
   * from `task_topics.operationId`. Survives across runs (created on add,
   * updated on resume) so it remains available after the topic completes —
   * unlike `runningOperation`, which is cleared when the run terminates.
   */
  operationId?: string | null;
  priority?: string | null;
  /**
   * Property-only: a field a person (or an agent acting for them) changed.
   * System transitions — the runner starting or finishing a run — are not
   * logged; the run row already carries them.
   */
  propertyChange?:
    | {
        field: 'automation';
        from: TaskAutomationSnapshot | null;
        to: TaskAutomationSnapshot | null;
      }
    | { field: 'priority'; from: number | null; to: number | null }
    | { field: 'status'; from: TaskStatus | null; to: TaskStatus };
  readAt?: string | null;
  resolvedAction?: string | null;
  resolvedAt?: string | null;
  resolvedComment?: string | null;
  /**
   * Topic-only: currently running Gateway operation, mirrored from
   * `topics.metadata.runningOperation`. Lets the task topic drawer establish
   * a Gateway WebSocket reconnection without a separate topic lookup.
   */
  runningOperation?: {
    assistantMessageId: string;
    heteroType?: string | null;
    operationId: string;
    scope?: string;
    threadId?: string | null;
  } | null;
  seq?: number | null;
  /** Topic-only: task that owns this run when a parent detail includes descendant topics. */
  sourceTaskId?: string | null;
  /** Topic-only: display identifier of the task that owns this run, e.g. T-12. */
  sourceTaskIdentifier?: string | null;
  /** Topic-only: display name of the task that owns this run. */
  sourceTaskName?: string | null;
  status?: string | null;
  summary?: string;
  taskId?: string | null;
  time?: string;
  title?: string;
  topicId?: string | null;
  /** Topic-only: what opened this round — `goal` marks a coordinator-started attempt. */
  trigger?: TaskRunTrigger | null;
  type: TaskActivityType;
  userId?: string | null;
  /**
   * Topic-only: the verification bound to this run. Present as soon as a
   * verify session exists — `status` is null while it is still being planned,
   * so the row can say "verifying" before there is a verdict.
   */
  verify?: TaskRunVerifySummary | null;
}

export interface TaskRunVerifySummary {
  /** The aggregate this round is chained onto — the link target. */
  acceptanceId: string | null;
  /** Checks that returned a passing verdict in this round. */
  passed: number;
  roundIndex: number | null;
  runId: string;
  status: string | null;
  /** Checks this round produced a result for; 0 while the plan is unexecuted. */
  total: number;
}

export interface TaskDetailData {
  activities?: TaskDetailActivity[];
  agentId?: string | null;
  /** ISO time the user archived the task; null when it is not archived. */
  archivedAt?: string | null;
  // null/undefined = no automation configured
  automationMode?: TaskAutomationMode | null;
  /**
   * Where each run's answer is posted (`config.delivery`), with the refusal of the latest post
   * when the Channel stopped taking them.
   */
  channelDelivery?: TaskChannelDelivery & { lastError?: TaskDeliveryContext['lastError'] };
  checkpoint?: CheckpointConfig;
  config?: Record<string, unknown>;
  createdAt?: string;
  /** Creator of the task; used by the UI to gate creator-only actions (e.g. make private). */
  createdByUserId?: string | null;
  dependencies?: Array<{ dependsOn: string; dependsOnId?: string; type: string }>;
  description?: string | null;
  /** Rich-editor JSON state for the instruction; preserves details markdown drops (image size, etc.). */
  editorData?: unknown;
  error?: string | null;
  /** Files attached to the task instruction (persistent context for every run). */
  files?: ChatFileItem[];
  /**
   * Set while the failure fuse holds a scheduled task paused: how many runs failed in a row and,
   * when the account owner has to act, why. Absent for any other pause.
   */
  fusePause?: { cause: TaskAutomationPauseCause | null; consecutiveFailures: number } | null;
  /** The goal this task (or its nearest goal-bound ancestor) belongs to; null when none. */
  goal?: { id: string; title: string } | null;
  // heartbeat.interval: periodic execution interval | heartbeat.timeout+lastAt: watchdog monitoring (detects stuck tasks)
  heartbeat?: {
    interval?: number | null;
    lastAt?: string | null;
    /** When the currently pending heartbeat tick was enqueued. */
    scheduledAt?: string | null;
    timeout?: number | null;
  };
  /** Stable database identity used by subject-bound aggregates such as Acceptance. */
  id?: string;
  identifier: string;
  instruction: string;
  labels?: TaskLabelRef[];
  name?: string | null;
  parent?: { id?: string; agentId?: string | null; identifier: string; name: string | null } | null;
  priority?: number | null;
  /** The project this task is filed under; null when it has none. */
  projectId?: string | null;
  /** The run that waits for a free concurrent-run slot and starts on its own; null when none. */
  queuedRun?: { queuedAt: string } | null;
  schedule?: {
    maxExecutions?: number | null;
    /**
     * `config.schedule.notifyOnSuccess`: whether a successful scheduled run notifies the
     * owner. Failures always notify. Missing = on, unless the task has a Channel
     * delivery (`channelDelivery`), then off.
     */
    notifyOnSuccess?: boolean;
    pattern?: string | null;
    timezone?: string | null;
  };
  /** When the current task execution started; drives live elapsed-time displays. */
  startedAt?: string;
  status: string;
  subtasks?: TaskDetailSubtask[];
  topicCount?: number;
  updatedAt?: string;
  userId?: string | null;
  /** Task Acceptance policy, exposed in the legacy TaskVerifyConfig API shape. */
  verify?: TaskVerifyConfig | null;
  /** Visibility within a workspace. 'public' is workspace-shared (default);
   *  'private' is only visible to the creator. Ignored in personal mode. */
  visibility?: 'private' | 'public';
  workspace?: TaskDetailWorkspaceNode[];
  /** Owning workspace; null for personal (non-workspace) tasks. */
  workspaceId?: string | null;
}
