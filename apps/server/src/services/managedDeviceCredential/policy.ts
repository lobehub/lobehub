import { CredsApiName, CredsIdentifier } from '@lobechat/builtin-tool-creds';
import type { LobeChatDatabase } from '@lobechat/database';
import type { TaskContext, TaskRunTrigger, UserInterventionConfig } from '@lobechat/types';
import { readChannelRun } from '@lobechat/types';

import { TaskModel } from '@/database/models/task';
import { TopicModel } from '@/database/models/topic';
import { CHANNEL_TOPIC_TRIGGER } from '@/database/utils/topicVisibility';
import { resolveForegroundInterventionConfig } from '@/server/services/aiAgent/foregroundIntervention';
import { readTaskRun } from '@/server/services/taskRunner/runProvenance';
import type { ToolExecutionContext } from '@/server/services/toolExecution/types';

/** Which variables a managed device accepts; a credential under any other name never reaches it. */
export { isManagedCredentialEnvName } from '@lobechat/local-file-shell/managed-credential-env';

const AUTHORIZE_TOOL_KEY = `${CredsIdentifier}/${CredsApiName.authorizeDeviceCredential}`;

/**
 * Operation metadata field listing the keys of saved credentials the requester attached to the
 * message this run answers, or allowed for its Agent on a credential card. The Channel dispatcher
 * and, for a run in the requester's own conversation, the hetero dispatcher are the only writers,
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
 * Whether every request the run answers is the requester's own words: a Channel run's dispatcher
 * records it, and so does the dispatcher of a run in their own conversation that carries keys.
 */
export const isRequesterAuthoredRun = (
  metadata: Record<string, unknown> | null | undefined,
): boolean =>
  readChannelRun(metadata)?.requesterAuthored ?? metadata?.[TOPIC_CREDENTIAL_RUN_FIELD] === true;

export const attachedCredentialKeys = (
  metadata: Record<string, unknown> | null | undefined,
): string[] => {
  const keys = metadata?.[ATTACHED_CREDENTIALS_FIELD];
  return Array.isArray(keys) ? keys.filter((key) => typeof key === 'string') : [];
};

const isAttached = (metadata: Record<string, unknown> | null | undefined, key: string) =>
  attachedCredentialKeys(metadata).includes(key);

/**
 * The credentials a key may resolve to for this run. The requester's own private one counts only
 * when they picked it for a run answering nothing but their own words.
 */
export const credentialScope = (
  metadata: Record<string, unknown> | null | undefined,
  key: string,
): { includePrivate?: true } =>
  isAttached(metadata, key) && isRequesterAuthoredRun(metadata) ? { includePrivate: true } : {};

/** The owner's own choice: auto approve, or this tool on their allow list. */
const ownerOptedIn = (config?: UserInterventionConfig) =>
  config?.approvalMode === 'auto-run' || config?.allowList?.includes(AUTHORIZE_TOOL_KEY) === true;

/** Triggers nobody can attach a prompt to: the Task runs exactly as it was written. */
const AUTOMATION_TRIGGERS = new Set<TaskRunTrigger>(['heartbeat', 'schedule']);

export interface ManagedCredentialPolicyRun {
  db: LobeChatDatabase;
  /** The credential asked for. */
  key: string;
  metadata: Record<string, unknown> | null | undefined;
  parentOperationId?: string | null;
  topicId?: string | null;
  trigger?: string | null;
  userId: string;
  workspaceId?: string;
}

/**
 * Whether an unattended run is the owner's own automation: a scheduled or
 * heartbeat tick of a Task this user wrote, directly or in an ordinary chat of
 * theirs. Anything that cannot be shown to be that is refused.
 *
 * `headless` alone says only that nobody is watching. A bot channel, an inbound
 * webhook and a sub-agent run headless too, and there the request may come from
 * someone who was let onto the computer but never given the account's saved
 * credentials.
 */
const isOwnerAutomation = async (
  ctx: Pick<ToolExecutionContext, 'botContext' | 'isSubAgent' | 'taskId'>,
  run: ManagedCredentialPolicyRun,
) => {
  if (ctx.botContext || ctx.isSubAgent) return false;
  const stamped = readTaskRun(run.metadata);
  if (!stamped || !AUTOMATION_TRIGGERS.has(stamped.trigger)) return false;
  const { taskId } = stamped;
  if (ctx.taskId !== taskId) return false;

  const task = await new TaskModel(run.db, run.userId, run.workspaceId).findById(taskId);
  if (!task || task.createdByUserId !== run.userId) return false;
  const originTopicId = (task.context as TaskContext | null)?.origin?.topicId;
  // Written by the user themselves, outside any agent turn.
  if (!originTopicId) return !task.createdByAgentId;
  // Written by an agent: only a conversation the owner was typing in counts,
  // not a bot channel, a webhook call or another unattended run.
  const topic = await new TopicModel(run.db, run.userId, run.workspaceId).findById(originTopicId);
  return (
    !!topic &&
    (!topic.trigger || topic.trigger === 'chat') &&
    !topic.metadata?.bot &&
    !topic.metadata?.botCreator
  );
};

/**
 * Whether an unattended run is the requester's own top-level Channel run:
 * started with `trigger === 'channel'` inside their private Channel topic, not
 * a shared-agent visitor turn, an inbound webhook wake on that topic, a bot
 * session or a child operation.
 *
 * A Channel run also answers what the requester never typed: another Agent's
 * question, a relay, an answer brought back. The trigger and the topic are the
 * same there, so the run counts only when its dispatcher recorded that the
 * requester typed every request it answers.
 */
const isOwnerChannelRun = async (
  ctx: Pick<ToolExecutionContext, 'agentShareVisitor' | 'botContext' | 'isSubAgent' | 'topicId'>,
  run: ManagedCredentialPolicyRun,
) => {
  if (ctx.botContext || ctx.isSubAgent || ctx.agentShareVisitor) return false;
  if (run.parentOperationId || run.trigger !== CHANNEL_TOPIC_TRIGGER) return false;
  if (!readChannelRun(run.metadata)?.requesterAuthored) return false;
  if (!run.topicId || ctx.topicId !== run.topicId) return false;

  const topic = await new TopicModel(run.db, run.userId, run.workspaceId).findById(run.topicId);
  return (
    !!topic &&
    topic.userId === run.userId &&
    topic.trigger === CHANNEL_TOPIC_TRIGGER &&
    !topic.senderId &&
    !topic.metadata?.bot &&
    !topic.metadata?.botCreator
  );
};

/**
 * Whether the approval policy covers an `authorizeDeviceCredential` call that no
 * person approved on a card.
 *
 * - A conversation follows the mode the run carries: auto approve, or the tool
 *   on the allow list. That is the rule the runtime gate applied before letting
 *   the call through; deriving it again keeps a call that reached the tool any
 *   other way from granting itself a credential.
 * - An unattended run carries no choice of the owner's, so it is covered only
 *   when it is the owner's own automation or top-level Channel run and their
 *   saved approval setting would have let the call through in a conversation.
 * - A credential the requester attached to the message is covered for the run answering it,
 *   attended or not: attaching it is the approval. It never reaches a sub-agent or a bot channel.
 */
export const coveredByApprovalPolicy = async (
  ctx: Pick<
    ToolExecutionContext,
    | 'agentShareVisitor'
    | 'botContext'
    | 'isSubAgent'
    | 'taskId'
    | 'topicId'
    | 'userInterventionConfig'
  >,
  run: ManagedCredentialPolicyRun,
) => {
  if (readChannelRun(run.metadata)?.requesterAuthored === false) return false;
  if (!ctx.botContext && !ctx.isSubAgent && isAttached(run.metadata, run.key)) return true;
  const config = ctx.userInterventionConfig;
  if (config?.approvalMode !== 'headless') return ownerOptedIn(config);
  if (!(await isOwnerAutomation(ctx, run)) && !(await isOwnerChannelRun(ctx, run))) return false;
  return ownerOptedIn(await resolveForegroundInterventionConfig(run.db, run.userId));
};
