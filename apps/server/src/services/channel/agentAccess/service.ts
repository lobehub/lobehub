import { AGENT_SHARE_DEVICE_ALLOW_USERS_LIMIT } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import type {
  AgentAccessDecision,
  AgentAccessDecisionOptions,
  AgentShareAuthorizationObserver,
} from '@lobechat/types';
import { isLiveAgentShareVisibility } from '@lobechat/types';
import { and, eq, inArray } from 'drizzle-orm';

import { AgentShareModel } from '@/database/models/agentShare';
import { ChannelError } from '@/database/repositories/channel';
import {
  accessRequestMetadata,
  approvalsCoveredBy,
  decideAgentAccessGrant,
  fileAgentAccessRequest,
  findAgentAccessRequest,
  otherPendingAgentAccessRequests,
} from '@/database/repositories/channel/agentAccess';
import { retryJob } from '@/database/repositories/channel/retry';
import { stopScope } from '@/database/repositories/channel/stop';
import { withChannelLock } from '@/database/repositories/channel/transaction';
import { OPEN_JOB_STATUSES } from '@/database/repositories/channel/writer';
import { channelJobs, channelMembers } from '@/database/schemas';
import type { Transaction } from '@/database/type';
import { AgentService } from '@/server/services/agent';

import { ChannelCoordinator } from '../ChannelCoordinator';
import { notifyChannel } from '../notify';
import { wakeChannel } from '../queue';
import { announceAgentAccessRequests, refreshAgentAccessCard } from './card';
import { evaluateShareAccess, resolveAgentAccess } from './resolve';

export interface RequestAgentAccessInput {
  agentId: string;
  channelId: string;
  /** A failed reply of the requester's (its card's `jobId`) to run again once the owner decides. */
  jobId?: string;
}

/**
 * Asking an Agent's owner to let someone use it, and the owner's answer. The requester asks from a
 * Channel they are in (a group, or their own conversation with the Agent); the owner decides on
 * the card posted in their conversation with the Agent (`announceAgentAccessRequests`).
 */
export class AgentAccessService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
    /** Receives the share access an owner's decision grants or takes back. */
    private readonly onAuthorizationChange?: AgentShareAuthorizationObserver,
  ) {}

  /** Whether the caller may use the Agent, for the client entering its conversation or profile. */
  check = (input: { agentId: string; channelId?: string }) =>
    resolveAgentAccess(this.db, {
      ...input,
      requesterUserId: this.userId,
      workspaceId: this.workspaceId ?? null,
    });

  /**
   * Files the caller's request with the Agent's owner and posts its card; asking again while one
   * waits only adds `jobId` to it. Refused when the caller can already use the Agent or nobody can
   * grant it.
   */
  request = async ({ agentId, channelId, jobId }: RequestAgentAccessInput) => {
    const access = await this.check({ agentId, channelId });
    if (access.state === 'unavailable' || !access.ownerId)
      throw new ChannelError('NOT_FOUND', 'Agent not found');
    if (access.state === 'ok') throw new ChannelError('CONFLICT', 'You can already use this Agent');

    await withChannelLock(this.db, channelId, async (tx) => {
      const members = await tx
        .select({
          agentId: channelMembers.agentId,
          id: channelMembers.id,
          userId: channelMembers.userId,
        })
        .from(channelMembers)
        .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.status, 'active')));
      const requester = members.find((member) => member.userId === this.userId);
      const agentMember = members.find((member) => member.agentId === agentId);
      if (!requester || !agentMember) throw new ChannelError('NOT_FOUND', 'Agent not found');
      if (jobId) {
        const [job] = await tx
          .select({ status: channelJobs.status })
          .from(channelJobs)
          .where(
            and(
              eq(channelJobs.channelId, channelId),
              eq(channelJobs.id, jobId),
              eq(channelJobs.memberId, agentMember.id),
              eq(channelJobs.requesterMemberId, requester.id),
            ),
          );
        if (job?.status !== 'failed') throw new ChannelError('NOT_FOUND', 'Reply not found');
      }
      await fileAgentAccessRequest(tx, channelId, {
        jobId,
        memberId: agentMember.id,
        missing: access.missing,
        ownerId: access.ownerId!,
        requesterMemberId: requester.id,
      });
    });
    await announceAgentAccessRequests(this.db, channelId);
    await notifyChannel(this.db, channelId);
    return this.check({ agentId, channelId });
  };

  /**
   * The owner's answer, idempotent. Approving first grants what the request lacks (see
   * {@link grantAgentAccess}); then either answer runs the replies it holds again: queued ones
   * wake with the Channel, failed ones it named go back to the queue, where an approved requester
   * runs and a declined one settles with the owner's refusal on its card. Revoking an approval
   * first takes back what it granted ({@link revokeAgentAccess}) and, in a group, stops the
   * requester's replies from the Agent that are queued or running there, since they ran on the
   * approval; the requester's next reply asks the owner again.
   *
   * Everything runs under the request's Channel lock, reading the request again inside it, so
   * decisions on one request are serialized: an approval that read `approved` just before a
   * revoke cannot grant the share again after the revoke took it back.
   *
   * `allChannels` approves the requester for every Channel they share with the Agent: it is
   * recorded on their share grant ({@link grantAgentAccess}), so later groups admit them without
   * a request, and their other requests for it that still wait are approved along with this one
   * ({@link approveCoveredRequests}). Approving an approved request this way widens it in place.
   * Revoking this request takes it all back: it withdraws the share grant it issued, and revokes
   * the requests approved along with it, which a link share would otherwise keep admitting.
   */
  decide = async (
    grantId: string,
    decision: AgentAccessDecision,
    options: AgentAccessDecisionOptions = {},
  ) => {
    const allChannels = decision === 'approve' && !!options.allChannels;
    const found = await findAgentAccessRequest(this.db, grantId);
    if (!found) throw new ChannelError('NOT_FOUND', 'Access request not found');

    const { agentId, changed, grant, requesterUserId, writers } = await withChannelLock(
      this.db,
      found.grant.channelId,
      async (tx, channel) => {
        // Nested writes run as savepoints of this transaction, under its lock.
        const db = tx as unknown as LobeChatDatabase;
        const row = await findAgentAccessRequest(db, grantId);
        if (!row?.agentId || row.grant.ownerId !== this.userId || row.ownerId !== this.userId)
          throw new ChannelError('NOT_FOUND', 'Access request not found');
        if (decision === 'approve' && ['approved', 'pending'].includes(row.grant.status)) {
          // Fail closed: the approval rests on the Agent being pulled into this Channel and the
          // requester still being in it, which is what lets it skip the share-creation gate.
          if (row.agentMemberStatus !== 'active')
            throw new ChannelError('CONFLICT', 'The Agent is no longer in this Channel');
          if (!row.requesterUserId || row.requesterStatus !== 'active')
            throw new ChannelError('CONFLICT', 'The requester is no longer in this Channel');
          await grantAgentAccess(db, {
            agentId: row.agentId,
            allChannels,
            channelId: row.grant.channelId,
            grantId,
            onAuthorizationChange: this.onAuthorizationChange,
            ownerId: this.userId,
            requesterUserId: row.requesterUserId,
            workspaceId: row.agentWorkspaceId,
          });
        }

        const writers: StoppedWriters = [];
        if (decision === 'revoke' && row.grant.status === 'approved') {
          if (row.requesterUserId)
            await revokeAgentAccess(db, {
              agentId: row.agentId,
              grantId,
              onAuthorizationChange: this.onAuthorizationChange,
              ownerId: this.userId,
              requesterUserId: row.requesterUserId,
              workspaceId: row.agentWorkspaceId,
            });
          // In a group the approval is what admitted these replies; a share that still admits
          // the requester elsewhere (a link share) does not, and the run's per-step share check
          // would let them go on. Their own conversation with the Agent runs on the share alone.
          if (channel.agentId !== row.agentId && row.grant.granteeMemberId)
            writers.push(
              ...(await stopRequesterReplies(
                tx,
                channel.id,
                row.grant.memberId,
                row.grant.granteeMemberId,
              )),
            );
        }

        const decided = await decideAgentAccessGrant(db, this.userId, grantId, decision, {
          allChannels,
        });
        if (decided.changed && decision !== 'revoke')
          for (const jobId of accessRequestMetadata(decided.grant).jobIds)
            await retryJob(tx, channel.id, jobId).catch(() => undefined);
        return {
          ...decided,
          agentId: row.agentId,
          requesterUserId: row.requesterUserId,
          writers,
        };
      },
    );

    if (writers.length) await new ChannelCoordinator(this.db).stopWriters(writers);
    if (changed) {
      // A decline settles the replies it held, which wake with the Channel; a revoke has none.
      if (decision !== 'revoke' || writers.length) await wakeChannel(grant.channelId);
      await notifyChannel(this.db, grant.channelId);
    }
    await refreshAgentAccessCard(this.db, {
      agentId,
      id: grant.id,
      ownerId: this.userId,
    });
    if (allChannels && grant.status === 'approved' && requesterUserId)
      await this.approveCoveredRequests({ agentId, grantId, requesterUserId });
    if (decision === 'revoke' && grant.status === 'revoked')
      for (const covered of await approvalsCoveredBy(this.db, grantId))
        await this.decide(covered.id, 'revoke');
    return { grant: { id: grant.id, status: grant.status } };
  };

  /**
   * After an approval for every Channel, approves the requester's other requests for the Agent
   * that still wait, so their cards settle and the replies they hold run. Their share half is
   * already granted, and re-granting it per request would move the share grant's source off the
   * approval for every Channel; so each only records the decision, marked as covered by it so
   * revoking it revokes them too, and requeues its replies.
   * Best-effort per request: a request that cannot settle stays pending, and the requester's
   * replies there still run, since the approval for every Channel admits them.
   */
  private approveCoveredRequests = async (params: {
    agentId: string;
    grantId: string;
    requesterUserId: string;
  }) => {
    const others = await otherPendingAgentAccessRequests(this.db, {
      ...params,
      ownerId: this.userId,
    });
    for (const other of others) {
      try {
        const { changed } = await withChannelLock(this.db, other.channelId, async (tx) => {
          const decided = await decideAgentAccessGrant(
            tx as unknown as LobeChatDatabase,
            this.userId,
            other.id,
            'approve',
            { coveredBy: params.grantId },
          );
          if (decided.changed)
            for (const jobId of accessRequestMetadata(decided.grant).jobIds)
              await retryJob(tx, other.channelId, jobId).catch(() => undefined);
          return decided;
        });
        if (changed) {
          await wakeChannel(other.channelId);
          await notifyChannel(this.db, other.channelId);
        }
        await refreshAgentAccessCard(this.db, {
          agentId: params.agentId,
          id: other.id,
          ownerId: this.userId,
        });
      } catch (error) {
        console.error(
          '[channel] Failed to approve a request an approval for every Channel covers',
          {
            error,
            grantId: other.id,
          },
        );
      }
    }
  };
}

/** Stopped replies whose writer is still held, for `ChannelCoordinator.stopWriters`. */
type StoppedWriters = Awaited<ReturnType<typeof stopScope>>;

/**
 * Stops the requester's replies from an Agent member that are queued or running in a Channel,
 * across its Threads. Returns those whose writer is still held, for the coordinator to stop.
 */
const stopRequesterReplies = async (
  tx: Transaction,
  channelId: string,
  memberId: string,
  requesterMemberId: string,
) => {
  const open = await tx
    .select({ id: channelJobs.id })
    .from(channelJobs)
    .where(
      and(
        eq(channelJobs.channelId, channelId),
        eq(channelJobs.memberId, memberId),
        eq(channelJobs.requesterMemberId, requesterMemberId),
        inArray(channelJobs.status, [...OPEN_JOB_STATUSES]),
      ),
    );
  const writers: StoppedWriters = [];
  for (const { id } of open) writers.push(...(await stopScope(tx, channelId, { jobId: id })));
  return writers;
};

/**
 * The share half of approving a request: what the requester lacked, granted on the Agent's share
 * so every surface (the share page, a direct conversation, the group it was asked in) reads it
 * alike. A share that admits nobody else is created, or resumed, as `card`, which admits only the
 * people its owner granted; a live one keeps its visibility. The requester holds a request grant
 * (`AgentShareModel.grantByRequest`). A local CLI Agent also lists them for its device
 * (`deviceAllowUserIds`, with `deviceAccess` at least `allowlist`), which their request grant
 * admits without being in the owner's address book (`resolveShareVisitorDeviceAccess`).
 * `allChannels` records the approval as one for every Channel on that grant. Idempotent.
 *
 * Neither the share-creation feature gate (`assertAgentShareCreationEnabled`) nor the share
 * model restriction (`AgentService.prepareShareModel`, `AGENT_SHARE_ALLOWED_PROVIDERS`) applies:
 * both guard a person publishing a share from share settings. Here the owner already pulled the
 * Agent into the Channel and approves one person there, and the share row is only how that grant
 * is recorded; the run path checks neither. Only called for an Agent that is an active member of
 * the request's Channel (`decide`), inside its transaction.
 */
export const grantAgentAccess = async (
  db: LobeChatDatabase,
  params: {
    agentId: string;
    allChannels?: boolean;
    channelId: string;
    grantId: string;
    /** Receives every share access the approval grants. */
    onAuthorizationChange?: AgentShareAuthorizationObserver;
    ownerId: string;
    requesterUserId: string;
    workspaceId: string | null;
  },
) => {
  const { agentId, onAuthorizationChange, ownerId, requesterUserId } = params;
  // Take the Agent row lock first, as every share mutation does (`revokeGrant`, `updateConfig`):
  // `withShareModelLock` skips it without a provider restriction, and writing the share grant
  // before it would invert the order against a concurrent revoke and deadlock. Held until the
  // caller's transaction (`decide`) commits.
  if (
    !(await AgentShareModel.lockScopedAgentRow(db, agentId, {
      userId: ownerId,
      workspaceId: params.workspaceId ?? undefined,
    }))
  )
    throw new ChannelError('NOT_FOUND', 'Agent not found');
  const agentService = new AgentService(db, ownerId, params.workspaceId ?? undefined);
  const shareId = await agentService.withShareModelLock(
    agentId,
    async (_service, shares) => {
      let share = await shares.getByAgentId(agentId);
      if (!share || !isLiveAgentShareVisibility(share.visibility)) {
        const created = await shares.create(agentId, 'card');
        share =
          created.visibility === 'private'
            ? await shares.updateVisibility(agentId, 'card')
            : await shares.getByAgentId(agentId);
      }
      if (!share) throw new ChannelError('NOT_FOUND', 'Agent share not found');
      return share.id;
    },
    { onAuthorizationChange },
  );
  await AgentShareModel.grantByRequest(
    db,
    {
      allChannels: params.allChannels,
      channelId: params.channelId,
      grantId: params.grantId,
      shareId,
      userId: requesterUserId,
    },
    { actorUserId: ownerId, onAuthorizationChange },
  );

  const share = await AgentShareModel.findByShareId(db, shareId);
  if (!share) throw new ChannelError('NOT_FOUND', 'Agent share not found');
  const access = await evaluateShareAccess(db, share, requesterUserId);
  if (!access.local || access.canUseDevice) return;

  const { deviceAccess, deviceAllowUserIds = [] } = share.shareConfig;
  if (
    !deviceAllowUserIds.includes(requesterUserId) &&
    deviceAllowUserIds.length >= AGENT_SHARE_DEVICE_ALLOW_USERS_LIMIT
  )
    throw new ChannelError('CONFLICT', 'The Agent’s device already allows the most people it can');
  await new AgentShareModel(db, ownerId, params.workspaceId ?? undefined, {
    onAuthorizationChange,
  }).updateConfig(agentId, {
    // `contacts` keeps admitting the address book; the list then names the people outside it.
    deviceAccess: deviceAccess === 'contacts' ? 'contacts' : 'allowlist',
    deviceAllowUserIds: [...new Set([...deviceAllowUserIds, requesterUserId])],
  });
  const updated = await AgentShareModel.findByShareId(db, shareId);
  // Device grants need Channels on for the owner; refuse instead of approving what cannot run.
  if (!updated || !(await evaluateShareAccess(db, updated, requesterUserId)).canUseDevice)
    throw new ChannelError('FORBIDDEN', 'Device access is not available for this Agent');
};

/**
 * Undoes {@link grantAgentAccess} when the owner revokes an approval: withdraws the share grant
 * that approval issued, and for a local CLI Agent takes the requester off its device allowlist. A
 * share grant the requester holds for another reason (a card the owner sent them) stays, and so
 * does a device listing when no grant of this approval was live, since the owner may have listed
 * them by hand. The share's visibility is left as is. Idempotent.
 */
export const revokeAgentAccess = async (
  db: LobeChatDatabase,
  params: {
    agentId: string;
    grantId: string;
    /** Receives every share access the revoke takes back. */
    onAuthorizationChange?: AgentShareAuthorizationObserver;
    ownerId: string;
    requesterUserId: string;
    workspaceId: string | null;
  },
) => {
  const { agentId, requesterUserId } = params;
  const shares = new AgentShareModel(db, params.ownerId, params.workspaceId ?? undefined, {
    onAuthorizationChange: params.onAuthorizationChange,
  });
  const withdrawn = await shares.revokeRequestGrant(agentId, requesterUserId, params.grantId);
  if (!withdrawn) return;
  const share = await shares.getByAgentId(agentId);
  const { deviceAllowUserIds = [] } = share?.shareConfig ?? {};
  if (!deviceAllowUserIds.includes(requesterUserId)) return;
  await shares.updateConfig(agentId, {
    deviceAllowUserIds: deviceAllowUserIds.filter((id) => id !== requesterUserId),
  });
};
