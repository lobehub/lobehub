import { createHash } from 'node:crypto';

import type {
  TaskCredentialAllowance,
  TaskCredentialAllowanceStatus,
  TaskRunTrigger,
} from '@lobechat/types';

import {
  ATTACHED_CREDENTIALS_FIELD,
  TASK_CREDENTIAL_OWNER_FIELD,
  TASK_CREDENTIAL_RUN_FIELD,
} from '@/server/services/managedDeviceCredential/fields';

/** Ticks nobody can attach a prompt to: the run is exactly the Task as it is written. */
const ALLOWANCE_TRIGGERS = new Set<TaskRunTrigger>(['heartbeat', 'schedule']);

interface AllowanceTask {
  assigneeAgentId?: string | null;
  assigneeUserId?: string | null;
  automationMode?: string | null;
  config?: unknown;
  createdByUserId: string;
  credentialAllowance?: TaskCredentialAllowance | null;
  description?: string | null;
  editorData?: unknown;
  instruction: string;
  name?: string | null;
  workspaceId?: string | null;
}

/** What people wrote around a Task that its run's prompt also carries. */
export interface TaskPromptContext {
  briefs: readonly { id: string; resolvedComment?: string | null }[];
  comments: readonly {
    content: string;
    createdAt: Date | string;
    editorData?: unknown;
    id: string;
    updatedAt: Date | string;
    /** The person behind the comment, also when an Agent is its named author. */
    userId: string;
  }[];
  parent?: { instruction: string; name?: string | null } | null;
}

/**
 * The Task's responsible person, the only one who may allow credentials on it and whose vault they
 * resolve from: the member assigned to it, or in a personal space, where nobody is, its creator.
 */
export const taskCredentialOwnerId = (task: AllowanceTask): string | null =>
  task.assigneeUserId ?? (task.workspaceId ? null : task.createdByUserId);

const time = (value: Date | string) => new Date(value).getTime();

/**
 * Fingerprint of the words a run of the Task is told to act on and someone other than its owner
 * can write: the Task's own text, attachments, review rubrics and skills, its parent's
 * instruction, and in a workspace the feedback on it. An untouched comment of the owner's own is
 * left out, so they can comment without confirming again. An edited one is not: any member may
 * edit a comment and the row does not say who did. Nor does a brief say who replied to it.
 */
export const hashTaskContent = (task: AllowanceTask, context: TaskPromptContext): string => {
  const ownerId = taskCredentialOwnerId(task);
  const { review, skills } = (task.config ?? {}) as { review?: unknown; skills?: unknown };
  const comments = context.comments
    .filter((c) => c.userId !== ownerId || time(c.updatedAt) !== time(c.createdAt))
    .map((c) => [c.id, c.content, c.editorData ?? null]);
  const replies = context.briefs
    .filter((b) => b.resolvedComment)
    .map((b) => [b.id, b.resolvedComment]);
  const content = [
    task.name ?? null,
    task.description ?? null,
    task.instruction,
    task.editorData ?? null,
    review ?? null,
    skills ?? null,
    context.parent ? [context.parent.name ?? null, context.parent.instruction] : null,
    // Nobody but the owner writes in a personal space.
    task.workspaceId ? [comments.toSorted(byId), replies.toSorted(byId)] : null,
  ];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
};

const byId = (a: unknown[], b: unknown[]) => (String(a[0]) < String(b[0]) ? -1 : 1);

/**
 * Whether the allowance still covers the Task as it is now. It is bound to what its owner looked
 * at when allowing it, so rewriting the Task, commenting on it, reassigning the Agent or handing
 * the Task to another person cannot carry the keys along.
 */
export const taskCredentialAllowanceStatus = (
  task: AllowanceTask,
  context: TaskPromptContext,
): TaskCredentialAllowanceStatus | undefined => {
  const allowance = task.credentialAllowance;
  if (!allowance?.keys?.length) return;
  if (allowance.allowedBy !== taskCredentialOwnerId(task)) return 'ownerChanged';
  if (allowance.agentId !== task.assigneeAgentId) return 'agentChanged';
  if (allowance.contentHash !== hashTaskContent(task, context)) return 'contentChanged';
  return 'active';
};

/**
 * What a Task run carries on its operation so its tools may use the keys allowed on the Task: the
 * same fields a requester's attached credentials set, plus whose vault they come from. Empty
 * unless this is a scheduled or heartbeat tick, or the responsible person trying the automated Task
 * out by hand (`startedBy`), with nothing added to the Task's own prompt, while the allowance still
 * matches the Task. `context` is what the run's prompt was built from, not a later read, so nothing can be in the prompt and gone by the time it is checked.
 */
export const taskRunCredentialMetadata = (
  task: AllowanceTask,
  run: {
    context: TaskPromptContext;
    extraPrompt?: string;
    /** The person who started a manual run themselves, of the Task exactly as a tick would run it. */
    startedBy?: string;
    trigger: TaskRunTrigger;
  },
): Record<string, unknown> => {
  if (run.extraPrompt) return {};
  // The setting only shows on an automated Task, so a Task taken off its schedule gives nothing.
  const isOwnTrial =
    run.trigger === 'manual' &&
    !!task.automationMode &&
    !!run.startedBy &&
    run.startedBy === taskCredentialOwnerId(task);
  if (!ALLOWANCE_TRIGGERS.has(run.trigger) && !isOwnTrial) return {};
  const allowance = task.credentialAllowance;
  if (!allowance || taskCredentialAllowanceStatus(task, run.context) !== 'active') return {};
  return {
    [ATTACHED_CREDENTIALS_FIELD]: allowance.keys,
    [TASK_CREDENTIAL_OWNER_FIELD]: allowance.allowedBy,
    [TASK_CREDENTIAL_RUN_FIELD]: true,
  };
};
