/**
 * Saved credentials a Task's own automation may use (`tasks.credential_allowance`).
 *
 * A scheduled or heartbeat run has nobody to attach a credential to its message, so the Task's
 * responsible person allows keys on the Task itself, in LobeHub, and the runs resolve them from
 * that person's vault. The responsible person is the member assigned to the Task; in a personal
 * space, where nobody is assigned, it is the Task's creator. The allowance holds key names only,
 * never a value, and is bound to what its owner looked at when allowing: what the Task says and
 * others' feedback on it, the assignee Agent and themselves as the responsible person. Once any of
 * them changes, the allowance stops reaching runs until it is allowed again. The responsible person
 * running the automated Task by hand, exactly as it is, gets the keys too, so they can try it out.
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
  /** Who allowed it: the responsible person then, whose vault the keys resolve from. */
  allowedBy: string;
  /** SHA-256 (hex) of the Task's content and others' feedback when allowed; any change gets nothing. */
  contentHash: string;
  /** Vault keys: `DC_CLI_TOKEN`, or one derived from a name, e.g. `dc-cli-token-x7k2m9`. */
  keys: string[];
}

/** Why an allowance on a Task does not reach its runs right now, or `active` when it does. */
export type TaskCredentialAllowanceStatus =
  'active' | 'agentChanged' | 'contentChanged' | 'ownerChanged';

/** The allowance as the Task detail shows it. */
export interface TaskCredentialAllowanceView {
  allowedAt?: string;
  /** Whether the viewer is the Task's responsible person, the only one who may change it. */
  canEdit: boolean;
  keys: string[];
  /** Absent when nothing is allowed. */
  status?: TaskCredentialAllowanceStatus;
}
