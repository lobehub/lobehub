/**
 * Saved credentials a Task's own automation may use (`tasks.credential_allowance`).
 *
 * A scheduled or heartbeat run has nobody to attach a credential to its message, so the Task's
 * creator allows keys on the Task itself, in LobeHub. The allowance holds key names only, never a
 * value, and is bound to what the creator looked at when allowing: the Task's instruction and its
 * assignee Agent. Once either changes, the allowance stops reaching runs until they allow it again.
 *
 * Written only by the `task.setCredentialAllowance` procedure from a person's own session, never by
 * a Task update, an Agent's tool or the `lh` CLI.
 */

/** Most keys one Task may allow. */
export const MAX_TASK_CREDENTIAL_KEYS = 10;

export interface TaskCredentialAllowance {
  /** The assignee Agent when allowed; another assignee gets nothing. */
  agentId: string;
  allowedAt: string;
  /** Who allowed it; always the Task's creator, whose vault the keys resolve from. */
  allowedBy: string;
  /** SHA-256 (hex) of the instruction when allowed; an edited instruction gets nothing. */
  instructionHash: string;
  /** Environment variable names, e.g. `DC_CLI_TOKEN`. */
  keys: string[];
}

/** Why an allowance on a Task does not reach its runs right now, or `active` when it does. */
export type TaskCredentialAllowanceStatus = 'active' | 'agentChanged' | 'instructionChanged';
