import { createHash } from 'node:crypto';

import type {
  TaskCredentialAllowance,
  TaskCredentialAllowanceStatus,
  TaskRunTrigger,
} from '@lobechat/types';

import {
  ATTACHED_CREDENTIALS_FIELD,
  TASK_CREDENTIAL_RUN_FIELD,
} from '@/server/services/managedDeviceCredential/fields';

/** Ticks nobody can attach a prompt to: the run is exactly the Task its creator wrote. */
const ALLOWANCE_TRIGGERS = new Set<TaskRunTrigger>(['heartbeat', 'schedule']);

export const hashTaskInstruction = (instruction: string) =>
  createHash('sha256').update(instruction).digest('hex');

interface AllowanceTask {
  assigneeAgentId?: string | null;
  createdByUserId: string;
  credentialAllowance?: TaskCredentialAllowance | null;
  instruction: string;
}

/**
 * Whether the allowance still covers the Task as it is now. It is bound to what its creator
 * looked at when allowing it, so an Agent that rewrites the instruction or reassigns the Task
 * cannot carry the keys along.
 */
export const taskCredentialAllowanceStatus = (
  task: AllowanceTask,
): TaskCredentialAllowanceStatus | undefined => {
  const allowance = task.credentialAllowance;
  if (!allowance?.keys?.length) return;
  if (allowance.agentId !== task.assigneeAgentId) return 'agentChanged';
  if (allowance.instructionHash !== hashTaskInstruction(task.instruction))
    return 'instructionChanged';
  return 'active';
};

/**
 * What a Task run carries on its operation so its tools may use the keys allowed on the Task: the
 * same fields a requester's attached credentials set. Empty unless this is a scheduled or
 * heartbeat tick, run as the Task's creator, with nothing added to the Task's own prompt, while
 * the allowance still matches the Task.
 */
export const taskRunCredentialMetadata = (
  task: AllowanceTask,
  run: { extraPrompt?: string; trigger: TaskRunTrigger; userId: string },
): Record<string, unknown> => {
  if (!ALLOWANCE_TRIGGERS.has(run.trigger) || run.extraPrompt) return {};
  const allowance = task.credentialAllowance;
  if (
    !allowance ||
    task.createdByUserId !== run.userId ||
    allowance.allowedBy !== run.userId ||
    taskCredentialAllowanceStatus(task) !== 'active'
  )
    return {};
  return { [ATTACHED_CREDENTIALS_FIELD]: allowance.keys, [TASK_CREDENTIAL_RUN_FIELD]: true };
};
