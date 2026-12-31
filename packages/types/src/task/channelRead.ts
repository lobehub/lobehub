import type { TaskCredentialAllowanceStatus } from './credential';

/**
 * Whether a Task's own automation may read Channels (`tasks.channel_read_allowance`).
 *
 * A scheduled run works unattended and runs as the Task's creator, so what it may read is that
 * person's to give: off until they allow it on the Task, in LobeHub. It then reads the group Channels both they and the
 * Task's Agent are in, and nothing else: no posting, reacting or asking. Like saved credentials
 * (see `TaskCredentialAllowance`) it is bound to what the Task said, its Agent and its owner when
 * allowed, so nobody else can rewrite the Task and read through the creator.
 *
 * Written only by the `task.setChannelReadAllowance` procedure from a person's own session.
 */
export interface TaskChannelReadAllowance {
  /** The assignee Agent when allowed; another assignee reads nothing. */
  agentId: string;
  allowedAt: string;
  /** The Task's creator, whom its runs act as. */
  allowedBy: string;
  /** SHA-256 (hex) of the Task's content and others' feedback when allowed. */
  contentHash: string;
}

/** The allowance as the Task detail shows it. */
export interface TaskChannelReadAllowanceView {
  allowed: boolean;
  allowedAt?: string;
  /** Whether the viewer is the Task's creator, on a deployment with Channels. */
  canEdit: boolean;
  /** Absent when nothing is allowed. */
  status?: TaskCredentialAllowanceStatus;
}

/**
 * Operation metadata flag of a Task run that may read Channels. Only the Task runner sets it, and
 * only while the allowance matches the Task; every read checks the Task still allows it.
 */
export const TASK_CHANNEL_READ_FIELD = 'taskChannelRead';

/** The `lobe-channel` APIs such a run gets. */
export const TASK_CHANNEL_READ_APIS = [
  'listChannels',
  'listThreads',
  'readMessage',
  'readMessages',
] as const;
