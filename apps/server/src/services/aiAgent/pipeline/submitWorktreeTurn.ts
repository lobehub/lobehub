import { goOperationId } from '@lobechat/const/operationId';
import {
  type AgentSenderMetadata,
  allowsAgentWorkingDirectory,
  type ComposerUserMessage,
  type FirstSendWorktree,
  isCheckoutOfSource,
  isWorkingDirectorySelectionFixed,
  type RequestClient,
  RequestTrigger,
  type WorkingDirConfig,
  type WorktreeStartRun,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { sql } from 'drizzle-orm';

import { DeviceModel } from '@/database/models/device';
import { MessageModel } from '@/database/models/message';
import { ProjectWorkingDirectoryModel } from '@/database/models/projectWorkingDirectory';
import { TopicModel } from '@/database/models/topic';
import { agentOperations } from '@/database/schemas/agentOperations';
import { sourceBinding } from '@/database/utils/operationSource';
import { commandKey } from '@/server/services/agentLoop/identity';
import { newTopicOutcome } from '@/server/services/agentLoop/start/support';
import { issueWorktreeReceipt } from '@/server/services/worktreeCleanup/receipt';
import { countNewTopic } from '@/server/utils/loopHostObservation';
import { toTitleText } from '@/utils/markdownToTxt';

import { assertAgentRelayHop } from '../sourceAttribution';
import type { InternalExecAgentParams } from '../types';
import { resolveNewTopicExtensions } from './newTopicExtensions';
import { resolveTopicOpenedBy } from './newTopicMetadata';
import { type PrecreatedTopicDeps, resolvePrecreatedTopicSnapshot } from './precreatedTopic';
import { resolveTurnProjectId } from './topicProject';

export interface SubmitWorktreeTurnInput {
  agentId: string;
  assistantMessageId: string;
  clientCapabilities?: string[];
  /** Deployment-specific parameters of the new topic; see `ExecAgentParams.extensions`. */
  extensions?: Record<string, string>;
  fileIds?: string[];
  mentionedAgents?: InternalExecAgentParams['mentionedAgents'];
  /** The model the topic pins instead of the agent's (a conversation continued in a new topic). */
  model?: string;
  /** The conversation this topic is opened from, recorded as `metadata.openedBy`. */
  openedByTopicId?: string;
  projectId?: string;
  projectWorkingDirectoryId?: string;
  prompt: string;
  /** Provider of {@link SubmitWorktreeTurnInput.model}. */
  provider?: string;
  selectedSkillIds?: string[];
  selectedToolIds?: string[];
  /**
   * The launching agent's operation (agent → agent): the user message carries
   * that agent as `metadata.agentSender`, as an `execAgent` send does.
   */
  sourceOperationId?: string;
  /** Title of the topic; without it the topic is named after the prompt. */
  title?: string;
  topicId: string;
  /** What initiated the run; defaults to `chat`. */
  trigger?: string;
  userInterventionConfig?: InternalExecAgentParams['userInterventionConfig'];
  userMessage?: ComposerUserMessage;
  userMessageId: string;
  worktree: FirstSendWorktree;
}

export interface SubmitWorktreeTurnDeps extends PrecreatedTopicDeps {
  /** `AiAgentService.resolveSourceAgentSnapshot`: the sender of an agent → agent send. */
  resolveAgentSender?: (
    agentId: string,
    sourceOperationId?: string,
  ) => Promise<AgentSenderMetadata | undefined>;
}

export type WorktreeTurnJob = Pick<
  SubmitWorktreeTurnInput,
  | 'assistantMessageId'
  | 'fileIds'
  | 'mentionedAgents'
  | 'selectedSkillIds'
  | 'selectedToolIds'
  | 'userInterventionConfig'
> & {
  checkout?: WorkingDirConfig;
  deviceWorkspaceId?: string;
  /** The run's trigger; absent on jobs saved before it was recorded (`chat`). */
  trigger?: string;
  userMessageId: string;
  worktree: FirstSendWorktree & { branch?: string; ownerNonce?: string; ownerToken?: string };
};

/** One per topic, so that every retry of a submit names the same operation. */
export const worktreeOperationId = (topicId: string) => `op_worktree_${topicId}`;

/**
 * Persist the conversation, first message and dispatch reservation together. `client` is the app
 * the turn was sent from, kept on the reservation row for the run that later consumes it.
 */
export const submitWorktreeTurn = async (
  deps: SubmitWorktreeTurnDeps,
  input: SubmitWorktreeTurnInput,
  { client }: { client?: RequestClient } = {},
) => {
  const { db, userId, workspaceId } = deps;
  const { agentId, fileIds, prompt, topicId, userMessage, userMessageId, worktree } = input;
  let deviceWorkspaceId: string | undefined;
  if (workspaceId) {
    const devices = new DeviceModel(db, userId, workspaceId);
    if (await devices.findWorkspaceDeviceById(worktree.deviceId)) deviceWorkspaceId = workspaceId;
    else if (!(await devices.findPersonalByDeviceId(worktree.deviceId)))
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Device not found.' });
  }
  const { agentConfig, snapshot } = await resolvePrecreatedTopicSnapshot(
    deps,
    agentId,
    input.model && input.provider ? { model: input.model, provider: input.provider } : undefined,
  );
  const config = agentConfig.agencyConfig;
  if (config?.heterogeneousProvider?.authMode === 'api') {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'This agent uses a provider binding that requires local Desktop execution.',
    });
  }
  const directory = input.projectWorkingDirectoryId
    ? await new ProjectWorkingDirectoryModel(db, userId, workspaceId).resolve(
        input.projectWorkingDirectoryId,
      )
    : undefined;
  if (directory && directory.deviceId !== worktree.deviceId)
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'The worktree must use the project directory’s device.',
    });
  const projectId = await resolveTurnProjectId(deps, {
    directoryProjectId: directory?.projectId,
    requestedProjectId: input.projectId,
  });
  if (
    config?.executionTargetSelectionPolicy === 'fixed' &&
    (config.executionTarget !== 'device' || config.boundDeviceId !== worktree.deviceId)
  ) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'The agent is fixed to another execution target.',
    });
  }
  // A worktree of the fixed directory is still that directory; any other repo is not.
  if (
    !allowsAgentWorkingDirectory(config, {
      deviceId: worktree.deviceId,
      path: worktree.sourcePath,
    }) ||
    // `path` is the checkout git runs in, so it must be that repo too.
    (isWorkingDirectorySelectionFixed(config) &&
      !isCheckoutOfSource(worktree.path, worktree.sourcePath))
  ) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'The agent is fixed to another working directory.',
    });
  }
  // Agent → agent attribution and relay bound, as an `execAgent` send applies them.
  const agentSender = input.sourceOperationId
    ? await deps.resolveAgentSender?.(agentId, input.sourceOperationId)
    : undefined;
  assertAgentRelayHop(agentSender);
  const openedBy = await resolveTopicOpenedBy(
    new TopicModel(db, userId, workspaceId),
    input.openedByTopicId,
  );
  const trigger = input.trigger ?? RequestTrigger.Chat;
  const messageTrigger = Object.values(RequestTrigger).includes(trigger as RequestTrigger)
    ? (trigger as RequestTrigger)
    : undefined;

  const now = new Date();
  const at = now.toISOString();
  const legacyOperationId = worktreeOperationId(topicId);
  const legacyRun: WorktreeStartRun = {
    createdAt: at,
    kind: 'worktree_start',
    operationId: legacyOperationId,
    runAt: at,
    updatedAt: at,
    userMessageId,
  };
  const receipt = issueWorktreeReceipt(userId);
  const job: WorktreeTurnJob = {
    assistantMessageId: input.assistantMessageId,
    deviceWorkspaceId,
    fileIds,
    mentionedAgents: input.mentionedAgents,
    selectedSkillIds: input.selectedSkillIds,
    selectedToolIds: input.selectedToolIds,
    ...(input.trigger && { trigger }),
    userInterventionConfig: input.userInterventionConfig,
    userMessageId,
    worktree: {
      ...worktree,
      ownerNonce: receipt?.nonce,
      ownerToken: receipt?.token,
    },
  };
  const title = input.title ?? toTitleText(prompt).slice(0, 50);

  const outcome = await newTopicOutcome(deps, {
    agentConfig,
    request: { clientCapabilities: input.clientCapabilities, interactiveStart: true },
    starting: snapshot,
  });

  const onGo = outcome === 'chosen';

  const { created, ...submitted } = await db.transaction(async (tx) => {
    // The client keeps these ids when retrying an ambiguous HTTP response.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${legacyOperationId}))`);
    const topics = new TopicModel(tx, userId, workspaceId);
    const messages = new MessageModel(tx, userId, workspaceId);
    const existing = await topics.findOwnTopicById(topicId);
    if (existing) {
      const persisted = await messages.findById(userMessageId);
      if (
        persisted?.topicId !== topicId ||
        existing.agentId !== agentId ||
        existing.userId !== userId
      )
        throw new TRPCError({ code: 'CONFLICT', message: 'This conversation already exists.' });
      return { created: false, topic: existing, userMessageId };
    }

    // Deployment parameters of the new topic, asked under the lock once the
    // topic is known not to exist: a retry of a submit that committed (or one
    // overlapping it) returns that topic above without asking again, since the
    // answer may have changed (an account used up). A refusal rolls back
    // before anything is written.
    const extensionMetadata = await resolveNewTopicExtensions({
      agentId,
      deviceId: worktree.deviceId,
      extensions: input.extensions,
      heterogeneousType: config?.heterogeneousProvider?.type,
      userId,
      workspaceId,
    });

    const created = await topics.create(
      {
        ...snapshot,
        agentId,
        metadata: {
          // The deployment's keys go first: keys the server sets itself win.
          ...extensionMetadata,
          ...snapshot.metadata,
          boundDeviceId: worktree.deviceId,
          deviceBindingPinned: true,
          ...(openedBy && { openedBy }),
          scheduledRun: legacyRun,
          ...(onGo && { harness: 'go-v1' }),
        },
        projectId,
        projectWorkingDirectoryId: directory?.id,
        status: 'scheduled',
        title,
        trigger,
      },
      topicId,
    );
    // The Go engine only takes ids of its own form.
    const operationId = onGo
      ? goOperationId({
          agentId,
          at: now.getTime(),
          digest: commandKey({ userId, workspaceId }, `worktree:${topicId}`),
          topicId,
        })
      : legacyOperationId;
    const scheduledRun = { ...legacyRun, operationId };
    if (onGo) await topics.armScheduledRun(topicId, scheduledRun);
    const topic = { ...created, metadata: { ...created.metadata, scheduledRun } };
    await messages.create(
      {
        agentId,
        content: prompt,
        editorData: userMessage?.editorData,
        files: fileIds,
        metadata: {
          ...userMessage?.metadata,
          ...(agentSender && { agentSender }),
          ...(messageTrigger && { trigger: messageTrigger }),
        },
        role: 'user',
        topicId,
      },
      userMessageId,
    );
    await tx.insert(agentOperations).values({
      agentId,
      id: operationId,
      ...(onGo && {
        appContext: { sourceBinding: sourceBinding({ agentId, userId, topicId, workspaceId }) },
      }),
      metadata: { ...(client && { client }), firstSendWorktree: job },
      status: 'idle',
      topicId,
      trigger,
      userId,
      workspaceId,
    });
    return { created: true, topic, userMessageId };
  });
  if (created) countNewTopic(outcome);
  return submitted;
};
