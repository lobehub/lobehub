/** Operation metadata fields of a run's saved credentials, apart from the policy that reads them. */

/**
 * Operation metadata field listing the keys of saved credentials the requester attached to the
 * message this run answers, allowed for its Agent on a credential card, or allowed on the Task it
 * runs. The Channel dispatcher, for a run in the requester's own conversation the hetero
 * dispatcher, and for a Task tick the Task runner are the only writers,
 * from a reference the person picked: never from the message's text, which can be pasted or written by others.
 */
export const ATTACHED_CREDENTIALS_FIELD = 'attachedCredentials';

/**
 * Operation metadata flag of a run in the requester's own ordinary conversation that carries the
 * keys they allowed its agent on a credential card there (`topicCredential`). Only the hetero
 * dispatcher sets it, for a turn the requester typed themselves; it stands for what
 * `channelRun.requesterAuthored` says of a Channel run.
 */
export const TOPIC_CREDENTIAL_RUN_FIELD = 'topicCredentialRun';

/**
 * Operation metadata flag of a scheduled or heartbeat Task run, or its responsible person's own
 * trial run, that carries the keys the Task's
 * responsible person allowed on the Task itself (`tasks.credential_allowance`). Only the Task runner sets it,
 * and only while the allowance still matches the Task's instruction and assignee; it stands for
 * what `channelRun.requesterAuthored` says of a Channel run.
 */
export const TASK_CREDENTIAL_RUN_FIELD = 'taskCredentialRun';

/**
 * Operation metadata field of such a Task run naming whose vault its keys resolve from: the
 * responsible person who allowed them, who need not be the user the tick runs as.
 */
export const TASK_CREDENTIAL_OWNER_FIELD = 'taskCredentialOwner';
