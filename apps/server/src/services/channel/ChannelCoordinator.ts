import { A2uiIdentifier } from '@lobechat/builtin-tool-a2ui';
import { ChannelIdentifier } from '@lobechat/builtin-tool-channel';
import {
  SHARE_VISITOR_MAX_FILE_SIZE,
  SHARE_VISITOR_MAX_FILES_PER_TURN,
  SHARE_VISITOR_PROMPT_MAX_LENGTH,
} from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import { buildChannelPrompt, CHANNEL_INSTRUCTIONS } from '@lobechat/prompts';
import type { ChannelExecutionConfig, ChannelSharedAgentAccess } from '@lobechat/types';
import { agentDisplayName, ChatErrorType, RequestTrigger } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';
import { and, eq, inArray } from 'drizzle-orm';
import { groupBy } from 'es-toolkit';
import pMap from 'p-map';

import { checkAgentShareSpendAllowance } from '@/business/server/agent-share/spendGate';
import { getServerDB } from '@/database/core/db-adaptor';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { AgentShareModel } from '@/database/models/agentShare';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import type { ChannelClaim, ChannelCoAddressedAgent } from '@/database/repositories/channel';
import { ChannelExecutionRepository } from '@/database/repositories/channel';
import { agentOperations, channelJobs, channelMembers, channels } from '@/database/schemas';
import { getServerDefaultAgentConfig } from '@/server/globalConfig';
import { extractTextFromMessage } from '@/server/services/agentRuntime/CompletionLifecycle/messageContent';
import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';
import { AiAgentService } from '@/server/services/aiAgent';
import type { AgentShareGate } from '@/server/services/aiAgent/shareGate';
import { recordShareRunResult } from '@/server/services/aiAgent/shareGate/runMetrics';
import { detectNoReply } from '@/server/services/conversationWake/noReply';
import { deviceGateway } from '@/server/services/deviceGateway';
import { getScopedOnlineDevices } from '@/server/services/deviceGateway/scopedDevices';
import { isQueueAgentRuntimeEnabled } from '@/server/services/queue/impls';
import { SystemAgentService } from '@/server/services/systemAgent';

import { announceAgentAccessRequests } from './agentAccess/card';
import { evaluateShareAccess } from './agentAccess/resolve';
import { reportAgentExchange } from './agentExchange';
import { resolveChannelAttachments } from './attachments';
import { ChannelRoutingService } from './ChannelRoutingService';
import { announceDeviceGrants } from './deviceGrantCard';
import { notifyChannelMentions } from './mention';
import { notifyChannel } from './notify';
import { type PickedOfflineDevice, wakePickedDevices } from './pickedDeviceWake';
import { registerLocalChannelAdvance, wakeChannel } from './queue';
import { reportChannelReplyFailure } from './replyError';
import { openChannelReply } from './replyOpening';
import { createRoutedDevicePresence, resolveChannelRoutedDevice } from './routedDevice';
import { unpostedRunSurfaces } from './runSurfaces';
import {
  importShareAttachments,
  readVisitorFiles,
  shareAttachmentLimitType,
  ShareAttachmentRefusal,
} from './shareAttachments';
import { createChannelWorktree } from './worktree';

const LEASE_MS = 60_000;

/**
 * A dispatch refused for a reason the requester can act on. Its `type` is kept on the failed
 * job, so the visitor of a shared Agent (whose failure text is otherwise redacted) still learns
 * why, in their own language.
 */
class ChannelDispatchError extends Error {
  constructor(
    readonly type: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Every refusal of a shared Agent's run its visitor can act on, with the readable text its failed
 * job carries. Sending never refuses for these: the message is written, and its reply fails with
 * one of these types, so every limit reads the same way and survives a reload. Raised by
 * {@link ChannelCoordinator.shareGate}, or by the run's own share guards (the turn guard's atomic
 * recount, the device checks of a local CLI Agent such as Claude Code or Codex), which name the
 * type as their message. A client explains the type in the viewer's language; the text is for one that does not know it.
 */
const SHARE_REFUSAL_MESSAGES: Record<string, string> = {
  [ChatErrorType.ShareHeterogeneousAgentUnsupported]:
    'This shared Agent cannot run for visitors in its current setup',
  [ChatErrorType.ShareHeteroDeviceUnavailable]: 'The device this shared Agent runs on is offline',
  [ChatErrorType.ShareMessageLimitExceeded]:
    'You have sent all the messages this shared Agent allows',
  [ChatErrorType.SharePromptTooLong]: `Messages to a shared Agent are limited to ${SHARE_VISITOR_PROMPT_MAX_LENGTH} characters`,
  [ChatErrorType.ShareAttachmentTooLarge]: `A message to a shared Agent can carry up to ${SHARE_VISITOR_MAX_FILES_PER_TURN} files of ${SHARE_VISITOR_MAX_FILE_SIZE / 1024 / 1024} MB each`,
  [ChatErrorType.ShareFileStorageExceeded]: 'This shared Agent has no room for more attachments',
  [ChatErrorType.ShareSpendLimitExceeded]: 'This shared Agent reached its monthly usage limit',
  [ChatErrorType.ShareFundingExhausted]:
    'This shared Agent has run out of funds for visitor replies',
};

const shareRefusal = (type: string) => new ChannelDispatchError(type, SHARE_REFUSAL_MESSAGES[type]);

const WORKING_DIRECTORY_NOT_FOUND = 'working_directory_not_found';

/** The run could not start because its working directory no longer exists on the device. */
const isWorkingDirectoryMissing = (error: unknown) => {
  if (!error || typeof error !== 'object') return false;
  const { body, code, type } = error as { body?: unknown; code?: unknown; type?: unknown };
  return (
    type === WORKING_DIRECTORY_NOT_FOUND ||
    code === WORKING_DIRECTORY_NOT_FOUND ||
    (!!body &&
      typeof body === 'object' &&
      (body as { code?: unknown }).code === WORKING_DIRECTORY_NOT_FOUND)
  );
};

/** The failure a refused dispatch records: its type and text, when the requester can act on it. */
const dispatchFailure = (error: unknown): { message: string; type: string } | undefined => {
  if (error instanceof ChannelDispatchError) return { message: error.message, type: error.type };
  if (error instanceof Error && Object.hasOwn(SHARE_REFUSAL_MESSAGES, error.message))
    return { message: SHARE_REFUSAL_MESSAGES[error.message], type: error.message };
};

/**
 * Count a shared Agent's reply retired before its run started. Such a reply never reaches the
 * runtime's completion, which counts every run that did start. A reply its requester cancelled
 * meanwhile is `interrupted`, not a failure; nothing counts when another worker settled it.
 */
const countShareAdmission = (
  retired: 'error' | 'interrupted' | false,
  failure?: { message: string; type: string },
) => {
  if (!retired) return;
  if (retired === 'interrupted') {
    recordShareRunResult({ outcome: 'interrupted', stage: 'admission' });
    return;
  }
  recordShareRunResult({
    errorType: failure?.type,
    outcome: failure ? 'refused' : 'error',
    stage: 'admission',
  });
};

/** A co-addressed Agent as the run reads it: its name, and its title when that says more. */
const describePeer = (agent: ChannelCoAddressedAgent) => {
  const name = agentDisplayName(agent);
  return name && agent.title && agent.title !== name ? `${name} (${agent.title})` : name;
};
// Limit startup IO, not the number of Agents that may execute concurrently.
const STARTUP_CONCURRENCY = 5;

/** Source-side coordination. Both Native and Codex execute through the ordinary Agent pipeline. */
export class ChannelCoordinator {
  private readonly executions: ChannelExecutionRepository;

  constructor(private readonly db: LobeChatDatabase) {
    this.executions = new ChannelExecutionRepository(db);
  }

  /** A shared Agent's run is its owner's, on topics tagged with the requester as sender. */
  private service(userId: string, workspaceId: string | null, shared?: boolean) {
    return new AiAgentService(this.db, userId, {
      ...(shared ? { includeShareVisitor: true } : {}),
      workspaceId: workspaceId ?? undefined,
    });
  }

  /**
   * Admit a visitor's message to a shared Agent right before submission, and build the gate the
   * run executes under. The one place a visitor's limits refuse a Channel reply, in the order the
   * share page checks them: the live share, the prompt length, the attachments' count and size,
   * the messages the visitor may send
   * (`maxMessagesPerVisitor`, across all their conversations with the Agent) and the share's
   * monthly spend. Like the spend limit, the message count is a guardrail rather than a
   * reservation: concurrent replies can each pass here, and the run's turn guard
   * (`reserveShareVisitorTurn`) refuses the one beyond the cap.
   */
  private async shareGate(
    access: ChannelSharedAgentAccess,
    agentId: string,
    requesterId: string,
    request: {
      /** The files of each of the visitor's messages the run reads, a quoted one included. */
      attachments: string[][];
      /** The visitor's own message; a message it quotes is not part of its prompt. */
      content: string;
    },
  ): Promise<AgentShareGate> {
    const share = await AgentShareModel.findByShareId(this.db, access.shareId);
    if (!share || share.agentId !== agentId || share.ownerId !== access.ownerId)
      throw new Error('This Agent is no longer shared');
    const granted = await evaluateShareAccess(this.db, share, requesterId);
    if (!granted.admits) throw new Error('This Agent is no longer shared');
    // A local CLI Agent runs for a visitor only on its owner's device. Without that grant the
    // request is refused here, before an opening acknowledges it: its card asks the owner.
    if (granted.local && !granted.canUseDevice)
      throw shareRefusal(ChatErrorType.ShareHeterogeneousAgentUnsupported);
    if (request.content.length > SHARE_VISITOR_PROMPT_MAX_LENGTH)
      throw shareRefusal(ChatErrorType.SharePromptTooLong);
    const fileIds = request.attachments.flat();
    let attachmentLimit: string | undefined;
    if (fileIds.length) {
      // The share page's per-message file count holds for each message, not the turn's total.
      const byId = new Map(
        (await readVisitorFiles(this.db, requesterId, fileIds)).map((file) => [file.id, file]),
      );
      attachmentLimit = shareAttachmentLimitType(
        request.attachments.map((ids) => [...new Set(ids)].flatMap((id) => byId.get(id) ?? [])),
        share.shareConfig.maxFileStorage,
      );
    }
    if (attachmentLimit) throw shareRefusal(attachmentLimit);
    const sent = await new TopicModel(
      this.db,
      share.ownerId,
      share.workspaceId ?? undefined,
      undefined,
      { includeShareVisitor: true },
    ).countMessagesBySender({ agentId, senderId: requesterId });
    if (sent >= share.shareConfig.maxMessagesPerVisitor)
      throw shareRefusal(ChatErrorType.ShareMessageLimitExceeded);
    const spend = await checkAgentShareSpendAllowance({
      agentId,
      monthlySpendLimit: share.shareConfig.monthlySpendLimit,
      ownerUserId: share.ownerId,
      shareId: share.shareId,
      tipsEnabled: share.shareConfig.tipsEnabled,
      visitorUserId: requesterId,
      workspaceId: share.workspaceId ?? undefined,
    });
    if (!spend.allowed)
      throw shareRefusal(spend.errorType ?? ChatErrorType.ShareSpendLimitExceeded);
    return {
      agentId,
      canUseDevice: granted.canUseDevice,
      shareConfig: share.shareConfig,
      shareId: share.shareId,
      visitorUserId: requesterId,
    };
  }

  /**
   * The visitor's attachments for a shared Agent's run, copied into the share: the run is its
   * owner's and cannot read the visitor's own files. Running out of the share's storage refuses
   * the reply like any other share limit.
   */
  private async shareAttachments(
    access: ChannelSharedAgentAccess,
    gate: AgentShareGate,
    fileIds: string[],
  ) {
    if (!fileIds.length) return {};
    try {
      return {
        fileIds: await importShareAttachments(
          this.db,
          {
            agentId: gate.agentId,
            maxFileStorage: gate.shareConfig.maxFileStorage,
            ownerId: access.ownerId,
            shareId: gate.shareId,
            visitorUserId: gate.visitorUserId,
            workspaceId: access.workspaceId,
          },
          await readVisitorFiles(this.db, gate.visitorUserId, fileIds),
        ),
      };
    } catch (error) {
      if (error instanceof ShareAttachmentRefusal) throw shareRefusal(error.type);
      throw error;
    }
  }

  advance = async (channelId: string) => {
    const [channel] = await this.db.select().from(channels).where(eq(channels.id, channelId));
    if (!channel) return;
    if (!channel.isDeleted && channel.status === 'active')
      await new ChannelRoutingService(this.db).advance(channelId);
    const { heads, inFlight } = await this.executions.candidates(channelId);
    const pending = [...inFlight, ...heads];

    // Persist recovery before dispatch; a worker can die after the device accepts a run.
    if (pending.length) await wakeChannel(channelId, LEASE_MS);

    const members = heads.length
      ? await this.db
          .select({ config: channelMembers.config, id: channelMembers.id })
          .from(channelMembers)
          .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.status, 'active')))
      : [];
    // A member with no device picked in the Channel runs where the Agent's own settings say, as
    // its requester: their presence decides whether that device is online. Read it here, outside
    // the channel lock; the claim only resolves which device it is.
    const unpicked = new Set(
      members.filter(({ config }) => !config?.deviceId).map((member) => member.id),
    );
    const requesterIds = [
      ...new Set(
        heads.filter((job) => unpicked.has(job.memberId)).map((job) => job.requesterMemberId),
      ),
    ];
    const requesters = requesterIds.length
      ? await this.db
          .select({ userId: channelMembers.userId })
          .from(channelMembers)
          .where(
            and(eq(channelMembers.channelId, channelId), inArray(channelMembers.id, requesterIds)),
          )
      : [];
    // A shared Agent's run executes as its owner; the claim reads that presence on demand.
    const routedPresence = createRoutedDevicePresence(this.db);
    await pMap(
      requesters.flatMap(({ userId }) => (userId ? [userId] : [])),
      (userId) => routedPresence.prefetch(userId, channel.workspaceId),
      { concurrency: 5 },
    );
    const owners = [
      ...new Set(
        members.flatMap(({ config }) => (config?.deviceOwnerId ? [config.deviceOwnerId] : [])),
      ),
    ];
    const presence = await pMap(
      owners,
      (owner) => getScopedOnlineDevices(this.db, owner, channel.workspaceId ?? undefined),
      { concurrency: 5 },
    );
    const onlineDeviceIds = presence
      .flat()
      .filter((device) => device.online)
      .map((device) => device.deviceId);
    // Devices picked in the Channel that a claim found offline; a sleeping cloud one is woken.
    const pickedOffline: PickedOfflineDevice[] = [];

    try {
      await pMap(
        Object.values(groupBy(pending, (job) => `${job.memberId}:${job.threadId ?? ''}`)),
        async (jobs) => {
          // Recover a branch's earlier runs before claiming in it, without delaying other
          // members or the member's other branches.
          for (const job of jobs) {
            if (job.status !== 'queued') {
              await this.complete(channelId, job.id, job.operationId ?? undefined);
              continue;
            }
            // Before the claim: a reply that moves into a Thread runs there from the start. A
            // shared Agent's reply opens only once its share admits the request.
            await openChannelReply(this.db, channelId, job.id, {
              admitShare: ({ agent, request, requesterUserId, share }) =>
                // Only a refusal skips the opening; a failed check leaves it to dispatch.
                this.shareGate(share, agent.id, requesterUserId, {
                  attachments: [request.fileIds ?? []],
                  content: request.content,
                }).then(
                  () => true,
                  (error) => !dispatchFailure(error),
                ),
            });
            let accessDenied = false;
            const claimNow = () =>
              this.executions.claim(channelId, job.id, {
                leaseMs: LEASE_MS,
                leaseOwner: crypto.randomUUID(),
                // Its owner declined the requester: the job settled failed, and its card says so.
                onAccessDenied: () => {
                  accessDenied = true;
                },
                onlineDeviceIds,
                onPickedDeviceOffline: (device) => {
                  pickedOffline.push(device);
                },
                routedDevice: (run) => resolveChannelRoutedDevice(this.db, run, routedPresence),
                serverDefaultAgentConfig: getServerDefaultAgentConfig(),
              });
            let claim = await claimNow();
            if (
              !claim &&
              (await this.moveToWorktree(channelId, job.id, channel.workspaceId, onlineDeviceIds))
            )
              claim = await claimNow();
            if (accessDenied) await this.reportFailure(channelId, job.id);
            await Promise.all([
              notifyChannel(this.db, channelId),
              claim ? this.dispatch(claim, channel.workspaceId, channel.projectId) : undefined,
            ]);
          }
        },
        { concurrency: STARTUP_CONCURRENCY, stopOnError: false },
      );
    } finally {
      if (pending.length) await notifyChannel(this.db, channelId);
    }
    if (pickedOffline.length)
      await wakePickedDevices(this.db, {
        channelId,
        devices: pickedOffline,
        onlineDeviceIds,
        workspaceId: channel.workspaceId,
      });
    // A claim that found the device made private since it was picked files a request, and so does
    // one whose requester may not use the Agent; ask their owners now.
    if (pending.length) {
      await announceDeviceGrants(this.db, channelId);
      await announceAgentAccessRequests(this.db, channelId);
    }
  };

  /**
   * A job held back only because another run uses its member's directory moves its branch into
   * a worktree of that directory instead of waiting. A directory that cannot host one (not a
   * git repo, device too old) is shared instead: the job runs in it alongside the other run.
   * Returns whether the claim is worth retrying.
   */
  private async moveToWorktree(
    channelId: string,
    jobId: string,
    workspaceId: string | null,
    onlineDeviceIds: string[],
  ) {
    const candidate = await this.executions.worktreeCandidate(channelId, jobId);
    if (!candidate || !onlineDeviceIds.includes(candidate.deviceId)) return false;
    // A device call, so it runs outside the channel lock; assignment rechecks the member.
    const created = await createChannelWorktree(candidate, workspaceId);
    if (created.path === undefined) {
      await this.executions.worktreeUnavailable(channelId, candidate, created.error);
      return true;
    }
    return this.executions.assignWorktree(channelId, candidate, created.path);
  }

  /**
   * `projectId` is the Channel's own project (`channels.projectId`), not one inferred
   * from the Agent: a Channel that belongs to a project runs inside it. It travels as
   * `appContext.projectId` so the run gets the project prompt, is recognised as the
   * project coordinator, and files the tasks it creates under the project.
   */
  private async dispatch(
    { job, member, topic }: ChannelClaim,
    channelWorkspaceId: string | null,
    channelProjectId?: string | null,
  ) {
    if (
      !job.operationId ||
      !job.leaseOwner ||
      !job.manifest ||
      !job.executionConfig ||
      !member.agentId ||
      !topic.userId
    )
      throw new Error('Incomplete Channel execution claim');
    const config: ChannelExecutionConfig = structuredClone(job.executionConfig);
    const { share } = config;
    // A shared Agent runs in its owner's scope, never the Channel's, and outside its projects.
    const workspaceId = share ? share.workspaceId : channelWorkspaceId;
    const projectId = share ? undefined : channelProjectId;
    // A device a member picked for this Agent in the Channel is authoritative for the run.
    // Without one the Channel binds nothing: the Agent runs where its own settings say, as the
    // requester's ordinary conversation with it would.
    if (config.deviceId)
      config.agencyConfig = {
        ...config.agencyConfig,
        executionTarget: 'device',
        executionTargetSelectionPolicy: 'fixed',
        boundDeviceId: config.deviceId,
        workingDirByDevice: config.workingDirectory
          ? { [config.deviceId]: config.workingDirectory }
          : {},
      };
    const completion: AgentHook = {
      id: `channel:${job.id}`,
      type: 'onComplete',
      ...(isQueueAgentRuntimeEnabled()
        ? {
            webhook: {
              url: '/api/agent/webhooks/channel-callback',
              delivery: 'qstash' as const,
              fallback: 'none' as const,
              body: { channelId: job.channelId, jobId: job.id },
            },
          }
        : {
            handler: async () => {
              await this.complete(job.channelId, job.id, job.operationId!);
              await wakeChannel(job.channelId);
            },
          }),
    };
    // Keep the lease while this call is alive. Once it expires it cannot be renewed, and
    // recovery may revoke it; see `revokeExpiredLease`.
    const lease = { leaseMs: LEASE_MS, leaseOwner: job.leaseOwner };
    const renew = setInterval(() => {
      this.executions
        .heartbeat(job.id, lease)
        .catch((error) => console.error('[channel:heartbeat]', error));
    }, LEASE_MS / 3);
    try {
      if (config.runtime === 'native' && config.deviceId) {
        const scope = await deviceGateway.executeToolCall(
          {
            deviceId: config.deviceId,
            operationId: job.operationId,
            userId: config.deviceOwnerId ?? topic.userId,
            workspaceId: workspaceId ?? undefined,
          },
          { apiName: 'beginNativeOperation', arguments: '{}', identifier: 'lobe-local-system' },
        );
        if (!scope.success || !isRecord(scope.state) || scope.state.registered !== true)
          throw new Error(
            (isRecord(scope.state) && scope.state.registered === false && scope.content) ||
              'Device cannot track Native operation lifetime; update its client',
          );
      }
      const resumed = !!job.manifest.resumed;
      const [input, context, primaryReply, opening, coAddressed, failure] = await Promise.all([
        this.executions.input(job.channelId, job.id),
        this.executions.recentContext(job.channelId, job.id),
        this.executions.primaryReply(job.channelId, job.id),
        this.executions.openingReply(job.channelId, job.id),
        this.executions.coAddressed(job.channelId, job.id),
        // A resumed reply tells the run why its previous turn stopped, from the card it left.
        resumed ? this.executions.replyError(job.channelId, job.id) : undefined,
      ]);
      // A shared Agent reads only what its visitor attached, from their own messages.
      const visitorAttachments =
        share && topic.senderId
          ? input
              .filter(({ author }) => author.type === 'user' && author.id === topic.senderId)
              .map((message) => message.fileIds ?? [])
          : [];
      const visitorFileIds = visitorAttachments.flat();
      const shareGate =
        share && topic.senderId
          ? await this.shareGate(share, member.agentId, topic.senderId, {
              content:
                input.find((message) => message.id === job.manifest!.requestMessageId)?.content ??
                '',
              attachments: visitorAttachments,
            })
          : undefined;
      if (share && !shareGate) throw new Error('A shared Agent run needs its requester');
      const attachments =
        share && shareGate
          ? await this.shareAttachments(share, shareGate, visitorFileIds)
          : await resolveChannelAttachments(this.db, topic.userId, workspaceId, input);
      // The last check before submission. A dispatcher that stalled past its lease stops
      // here; one that already passed it can only consume the still-idle reservation.
      if (!(await this.executions.heartbeat(job.id, lease)))
        throw new Error('The Channel dispatch lease expired before submission');
      const result = await this.service(topic.userId, workspaceId, !!share).execAgent({
        // A reply may answer with a card; its surfaces publish with the reply's text.
        additionalPluginIds: [ChannelIdentifier, A2uiIdentifier],
        agentId: member.agentId,
        agentConfigSnapshot: config,
        // No device picked in the Channel: the requester's own device for this Agent applies.
        snapshotFollowsCallerDevice: !config.deviceId,
        appContext: { ...(projectId ? { projectId } : {}), topicId: topic.id },
        deviceId: config.deviceId,
        ...attachments,
        hooks: [completion],
        instructions: CHANNEL_INSTRUCTIONS,
        prompt: buildChannelPrompt(job.manifest, input, {
          context: context.messages,
          omitted: context.omitted,
          opening,
          peers: coAddressed.map(describePeer).filter((peer): peer is string => !!peer),
          primaryReply,
          ...(resumed && { resume: { reason: failure?.summary } }),
          wake: job.wake,
        }),
        reservedOperationId: job.operationId,
        shareGate,
        // A shared Agent's run is the owner's, paid by the share and read by a visitor: it is
        // recorded as a share run so usage separates it from the owner's own Channel runs. The
        // Channel reply flow keys off the reserved operation and job, never this label.
        trigger: share ? RequestTrigger.AgentShare : 'channel',
        // Nobody can approve a tool mid-run, so tools run without approval. For a shared Agent
        // that is limited to what the creator granted: `shareGate` keeps ungranted tools out of
        // the run and blocks their calls, so granting a tool is the creator's consent to run it.
        userInterventionConfig: { approvalMode: 'headless' },
      });
      if (!result.success) throw new Error(result.error || 'Agent could not start');
      await this.executions.accepted(job.channelId, job.id);
    } catch (error) {
      console.error('[channel:dispatch]', error);
      const failure = dispatchFailure(error);
      const operation = await new AgentOperationModel(
        this.db,
        topic.userId,
        workspaceId ?? undefined,
      ).findById(job.operationId);
      if (operation?.status === 'idle') {
        const retired = await this.executions.retireReservation(job.channelId, job.id, failure);
        if (share) countShareAdmission(retired, failure);
      } else
        await this.executions.fail(
          job.channelId,
          job.id,
          failure ?? { message: error instanceof Error ? error.message : 'Agent could not start' },
        );
      await this.reportFailure(job.channelId, job.id);
    } finally {
      clearInterval(renew);
      await this.executions.finishDispatch(job.channelId, job.id, lease.leaseOwner);
      await notifyChannel(this.db, job.channelId);
      await wakeChannel(job.channelId);
    }
  }

  /**
   * Callbacks carry identity only; read the authoritative final reply from ordinary storage.
   * Every outcome that settles the job notifies its viewers: the wake that follows a callback
   * notifies only while work is left, so a settled job would otherwise show at work until a poll.
   */
  complete = async (channelId: string, jobId: string, operationId?: string) => {
    const [row] = await this.db
      .select({ job: channelJobs, operation: agentOperations })
      .from(channelJobs)
      .leftJoin(agentOperations, eq(agentOperations.id, channelJobs.operationId))
      .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.id, jobId)))
      .limit(1);
    if (!row || !operationId || row.job.operationId !== operationId) return;
    const { job, operation } = row;
    if (!operation || !job.manifest) return;
    if (
      operation.status === 'idle' &&
      job.leaseExpiresAt &&
      job.leaseExpiresAt.getTime() < Date.now()
    ) {
      // A reservation that was never started can be retired. Its old dispatcher cannot
      // initialise this now-terminal operation, even if it resumes after a process stall.
      const retired = await this.executions.retireReservation(channelId, jobId);
      if (job.executionConfig?.share) countShareAdmission(retired);
      if (retired) {
        await this.reportFailure(channelId, jobId);
        await notifyChannel(this.db, channelId);
      }
      return;
    }
    // Already settled in silence (no draft to publish), or its publication was revoked: there is
    // only the writer to release.
    if (job.publicationRevoked || (operation.status === 'done' && job.status === 'silent')) {
      await this.stopWriters([job]);
      await notifyChannel(this.db, channelId);
      return;
    }
    if (operation.status === 'done') {
      let reply = job.draft;
      const messages =
        operation.userId && job.topicId
          ? new MessageModel(
              this.db,
              operation.userId,
              operation.workspaceId ?? undefined,
              undefined,
              job.executionConfig?.share ? { includeShareVisitor: true } : undefined,
            )
          : undefined;
      // Cards the run drew, less those it already posted elsewhere (postMessage). Read on every
      // attempt, so a publish retried after a crash keeps them.
      const surfaces =
        messages && job.topicId
          ? await unpostedRunSurfaces(messages, operationId, job.topicId)
          : [];
      if (job.draft === null) {
        if (!messages || !job.topicId) return;
        const final = await messages.findLatestAssistantByOperationId({
          operationId,
          topicId: job.topicId,
        });
        const content = final?.tools?.length ? undefined : extractTextFromMessage(final);
        // A wake nobody asked for may end in silence. Settled like a reply, not a failure.
        // A run that stopped on a tool call (out of steps) did not choose silence: it failed.
        // A run that asked its requester something always posts the questions, whatever it
        // wrote around them: a card nobody sees cannot be answered. A card it drew is posted
        // the same way, even with no words after it.
        const carded = !!job.ask || surfaces.length > 0;
        const silence =
          final?.tools?.length || carded
            ? undefined
            : detectNoReply({ content, wakeKind: job.wake?.kind });
        if (silence && (await this.executions.silence(channelId, jobId, silence.reason))) {
          await this.stopWriters([job]);
          await notifyChannel(this.db, channelId);
          return;
        }
        const text = carded && detectNoReply({ content, wakeKind: 'followup' }) ? '' : content;
        if (!text?.trim() && !carded) {
          await this.stopWriters([job]);
          await notifyChannel(this.db, channelId);
          return;
        }
        await this.executions.accepted(channelId, jobId);
        await this.executions.saveDraft(channelId, jobId, text ?? '');
        reply = text ?? '';
      }
      const replyMessageId = await this.executions.publish(channelId, jobId, surfaces);
      await this.stopWriters([job]);
      // `@Name` in the reply addresses people and Agents like a person's mention does.
      const mentioned = await this.executions
        .deliverReplyMentions(channelId, replyMessageId)
        .catch((error) => {
          console.error('[channel:reply-mentions]', error);
          return undefined;
        });
      await notifyChannel(this.db, channelId);
      if (mentioned?.mentions.length && operation.userId)
        notifyChannelMentions(
          this.db,
          {
            // The Agent wrote it, so the person it ran for is notified like anyone else.
            includeActor: true,
            userId: operation.userId,
            workspaceId: mentioned.workspaceId ?? undefined,
          },
          { channelId, id: replyMessageId, mentions: mentioned.mentions },
        );
      if (mentioned?.woke) await wakeChannel(channelId);
      // Between Agents, an answer wakes the Agent that asked, and what that Agent concludes from
      // it is posted where its asking began.
      if (await this.executions.deliverAnswerToAsker(channelId, replyMessageId))
        await wakeChannel(channelId);
      await reportAgentExchange(this.db, { channelId, jobId, replyMessageId }).catch((error) =>
        console.error('[channel:agent-exchange]', error),
      );
      this.summarizeTopicTitle(channelId, jobId, {
        lastAssistantContent: reply,
        topicId: job.topicId,
        userId: operation.userId,
        workspaceId: operation.workspaceId,
      });
    } else if (['error', 'interrupted', 'abandoned'].includes(operation.status)) {
      // The branch's worktree folder was removed on the device: forget it, so a retry runs in
      // the configured directory or a fresh worktree instead of failing the same way again.
      if (isWorkingDirectoryMissing(operation.error))
        await this.executions.dropMissingWorktree(channelId, jobId);
      await this.executions.fail(channelId, jobId, {
        message: 'Agent execution ended without a reply',
      });
      await this.reportFailure(channelId, jobId);
      if (job.writerHeld) await this.stopWriters([job]);
      // Device cancellation/unknown outcomes keep the physical writer until confirmed by stop.
      await notifyChannel(this.db, channelId);
    }
  };

  /**
   * A reply that failed for a system reason shows a card in the Agent's reply slot. Best-effort
   * and idempotent per run: the card is posted before this returns, its model-written explanation
   * follows in the background.
   */
  private async reportFailure(channelId: string, jobId: string) {
    const reported = await reportChannelReplyFailure(this.db, channelId, jobId);
    reported?.refinement?.catch(() => undefined);
  }

  /**
   * Names a responder's topic after its first published reply, as the bot callback does. The
   * title comes from the request itself: the topic's user message is the wrapped Channel prompt.
   * Best-effort, so it never affects delivery.
   */
  private summarizeTopicTitle(
    channelId: string,
    jobId: string,
    {
      lastAssistantContent,
      topicId,
      userId,
      workspaceId,
    }: {
      lastAssistantContent: string | null;
      topicId: string | null;
      userId: string | null;
      workspaceId: string | null;
    },
  ): void {
    if (!lastAssistantContent || !topicId || !userId) return;

    const topicModel = new TopicModel(this.db, userId, workspaceId ?? undefined);
    topicModel
      .findById(topicId)
      .then(async (topic) => {
        if (topic?.title) return;

        const input = await this.executions.input(channelId, jobId);
        const userPrompt = input.map((message) => message.content).join('\n');
        if (!userPrompt) return;

        const title = await new SystemAgentService(
          this.db,
          userId,
          workspaceId ?? undefined,
        ).generateTopicTitle({ lastAssistantContent, topicId, userPrompt });
        if (!title) return;

        await topicModel.update(topicId, { title });
        // Viewers read the title from the Channel view, which was sent before it existed.
        await notifyChannel(this.db, channelId);
      })
      .catch((error) => {
        console.error('[channel:summarizeTopicTitle]', error);
      });
  }

  stopWriters = async (
    jobs: Array<{ channelId: string; id: string; operationId: string | null }>,
  ) => {
    for (const job of jobs) {
      if (!job.operationId) continue;
      const [row] = await this.db
        .select({ operation: agentOperations, config: channelJobs.executionConfig })
        .from(agentOperations)
        .innerJoin(channelJobs, eq(channelJobs.operationId, agentOperations.id))
        .where(eq(agentOperations.id, job.operationId));
      if (!row?.operation.userId) continue;
      const retired = await this.executions.retireReservation(job.channelId, job.id);
      if (retired) {
        // A reply stopped before its run started never reaches the runtime's count.
        if (row.config?.share) countShareAdmission(retired);
        continue;
      }
      // Cancellation must not release the writer while a dispatcher can still submit
      // its network request. An operation result alone does not prove device exit.
      const [current] = await this.db.select().from(channelJobs).where(eq(channelJobs.id, job.id));
      if (!current?.writerHeld) continue;
      // A dispatcher that died before settling leaves its lease behind. Once expired, revoke
      // it and still require the device to confirm termination below.
      const dispatch = current.leaseOwner
        ? await this.executions.revokeExpiredLease(job.channelId, job.id)
        : 'settled';
      if (dispatch === 'live') continue;
      // A Native run, or any run with no device picked in the Channel, went through the
      // ordinary pipeline, which knows where it routed the run; stop it there. Only a run on a
      // device picked in the Channel needs that device to confirm the external process exited.
      if (row.config?.runtime === 'native' || !row.config?.deviceId) {
        const result = await this.service(
          row.operation.userId,
          row.operation.workspaceId,
          !!row.config?.share,
        ).interruptTask({
          operationId: job.operationId,
          topicId: row.operation.topicId ?? undefined,
        });
        // The ordinary pipeline may have run it on a device. A terminal status does not prove that
        // process exited (a lost acknowledgement can fail the operation while it runs on), so an
        // unconfirmed device cancellation keeps the writer, as for a device picked in the Channel.
        if (result.deviceCancellationConfirmed === false) continue;
        if (
          !result.success &&
          !['done', 'error', 'interrupted', 'abandoned'].includes(row.operation.status)
        )
          continue;
        if (row.config?.runtime === 'native' && row.config.deviceId) {
          const stopped = await deviceGateway.executeToolCall(
            {
              deviceId: row.config.deviceId,
              operationId: job.operationId,
              userId: row.config.deviceOwnerId ?? row.operation.userId,
              workspaceId: row.operation.workspaceId ?? undefined,
            },
            { apiName: 'cancelNativeOperation', arguments: '{}', identifier: 'lobe-local-system' },
            10_000,
          );
          if (!stopped.success || !isRecord(stopped.state) || stopped.state.exited !== true)
            continue;
        }
        await this.executions.releaseWriter(job.channelId, job.id);
        // A run that ended without a reply fails only on release.
        await this.reportFailure(job.channelId, job.id);
      } else {
        // Use the frozen identity even if runtime cleanup already removed the topic marker.
        const result = await deviceGateway.executeToolCall(
          {
            deviceId: row.config.deviceId,
            userId: row.config.deviceOwnerId ?? row.operation.userId,
            workspaceId: row.operation.workspaceId ?? undefined,
          },
          {
            apiName: 'cancelHeteroTask',
            arguments: JSON.stringify({ signal: 'SIGINT', taskId: job.operationId }),
            identifier: 'cancelHeteroTask',
          },
          10_000,
        );
        const exited = result.success && isRecord(result.state) && result.state.exited === true;
        // "No such process" proves nothing while a revoked dispatcher may still submit the
        // start late, and the device keeps no record that would refuse it. Only a run the
        // device itself reported done shows that the one submission already arrived.
        const unseen = isRecord(result.state) && result.state.reason === 'not_found';
        if (exited && (dispatch !== 'revoked' || !unseen || row.operation.status === 'done')) {
          await this.executions.releaseWriter(job.channelId, job.id);
          await this.reportFailure(job.channelId, job.id);
        }
      }
    }
  };
}

registerLocalChannelAdvance(async (channelId) => {
  await new ChannelCoordinator(await getServerDB()).advance(channelId);
});
