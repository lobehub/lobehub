import { CredsApiName, CredsIdentifier } from '@lobechat/builtin-tool-creds';
import type { LobeChatDatabase } from '@lobechat/database';
import type { TaskContext, TaskRunTrigger, UserInterventionConfig } from '@lobechat/types';

import { TaskModel } from '@/database/models/task';
import { TopicModel } from '@/database/models/topic';
import { resolveForegroundInterventionConfig } from '@/server/services/aiAgent/foregroundIntervention';
import { readTaskRun } from '@/server/services/taskRunner/runProvenance';
import type { ToolExecutionContext } from '@/server/services/toolExecution/types';

const AUTHORIZE_TOOL_KEY = `${CredsIdentifier}/${CredsApiName.authorizeDeviceCredential}`;

/** The owner's own choice: auto approve, or this tool on their allow list. */
const ownerOptedIn = (config?: UserInterventionConfig) =>
  config?.approvalMode === 'auto-run' || config?.allowList?.includes(AUTHORIZE_TOOL_KEY) === true;

/** Triggers nobody can attach a prompt to: the Task runs exactly as it was written. */
const AUTOMATION_TRIGGERS = new Set<TaskRunTrigger>(['heartbeat', 'schedule']);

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
  run: {
    db: LobeChatDatabase;
    metadata: Record<string, unknown> | null | undefined;
    userId: string;
    workspaceId?: string;
  },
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
 * Whether the approval policy covers an `authorizeDeviceCredential` call that no
 * person approved on a card.
 *
 * - A conversation follows the mode the run carries: auto approve, or the tool
 *   on the allow list. That is the rule the runtime gate applied before letting
 *   the call through; deriving it again keeps a call that reached the tool any
 *   other way from granting itself a credential.
 * - An unattended run carries no choice of the owner's, so it is covered only
 *   when it is the owner's own automation and their saved approval setting
 *   would have let the call through in a conversation.
 */
export const coveredByApprovalPolicy = async (
  ctx: Pick<
    ToolExecutionContext,
    'botContext' | 'isSubAgent' | 'taskId' | 'userInterventionConfig'
  >,
  run: {
    db: LobeChatDatabase;
    metadata: Record<string, unknown> | null | undefined;
    userId: string;
    workspaceId?: string;
  },
) => {
  const config = ctx.userInterventionConfig;
  if (config?.approvalMode !== 'headless') return ownerOptedIn(config);
  if (!(await isOwnerAutomation(ctx, run))) return false;
  return ownerOptedIn(await resolveForegroundInterventionConfig(run.db, run.userId));
};
