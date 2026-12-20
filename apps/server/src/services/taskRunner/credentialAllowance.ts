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

export const hashTaskInstruction = (instruction: string) =>
  createHash('sha256').update(instruction).digest('hex');

interface AllowanceTask {
  assigneeAgentId?: string | null;
  assigneeUserId?: string | null;
  createdByUserId: string;
  credentialAllowance?: TaskCredentialAllowance | null;
  instruction: string;
  workspaceId?: string | null;
}

/**
 * The Task's responsible person, the only one who may allow credentials on it and whose vault they
 * resolve from: the member assigned to it, or in a personal space, where nobody is, its creator.
 */
export const taskCredentialOwnerId = (task: AllowanceTask): string | null =>
  task.assigneeUserId ?? (task.workspaceId ? null : task.createdByUserId);

/**
 * Whether the allowance still covers the Task as it is now. It is bound to what its owner looked
 * at when allowing it, so rewriting the instruction, reassigning the Agent or handing the Task to
 * another person cannot carry the keys along.
 */
export const taskCredentialAllowanceStatus = (
  task: AllowanceTask,
): TaskCredentialAllowanceStatus | undefined => {
  const allowance = task.credentialAllowance;
  if (!allowance?.keys?.length) return;
  if (allowance.allowedBy !== taskCredentialOwnerId(task)) return 'ownerChanged';
  if (allowance.agentId !== task.assigneeAgentId) return 'agentChanged';
  if (allowance.instructionHash !== hashTaskInstruction(task.instruction))
    return 'instructionChanged';
  return 'active';
};

/** A Task comment as far as who wrote it goes. */
export interface AllowanceComment {
  authorUserId?: string | null;
}

/**
 * What a Task run carries on its operation so its tools may use the keys allowed on the Task: the
 * same fields a requester's attached credentials set, plus whose vault they come from. Empty
 * unless this is a scheduled or heartbeat tick with nothing added to the Task's own prompt, while
 * the allowance still matches the Task, and no one but its owner commented on the Task: comments
 * go into every run's prompt, and the instruction hash does not cover them.
 */
export const taskRunCredentialMetadata = (
  task: AllowanceTask,
  run: { comments: readonly AllowanceComment[]; extraPrompt?: string; trigger: TaskRunTrigger },
): Record<string, unknown> => {
  if (!ALLOWANCE_TRIGGERS.has(run.trigger) || run.extraPrompt) return {};
  const allowance = task.credentialAllowance;
  if (!allowance || taskCredentialAllowanceStatus(task) !== 'active') return {};
  if (run.comments.some((c) => c.authorUserId && c.authorUserId !== allowance.allowedBy)) return {};
  return {
    [ATTACHED_CREDENTIALS_FIELD]: allowance.keys,
    [TASK_CREDENTIAL_OWNER_FIELD]: allowance.allowedBy,
    [TASK_CREDENTIAL_RUN_FIELD]: true,
  };
};
