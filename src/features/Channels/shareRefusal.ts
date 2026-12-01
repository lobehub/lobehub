import type { ChannelDetail, ChannelPublicJob, ContactUserProfile } from '@lobechat/types';
import { ChatErrorType } from '@lobechat/types';

/**
 * The share refusals whose reply will never come, and what the visitor can do next. The
 * Agent's own failure reply says why (`replyError`); these add the way on under it. Running out
 * of messages, of the share's attachment storage or of its monthly usage is the owner's limit,
 * and running an Agent on the owner's own machine needs the owner's permission, so the visitor
 * may ask the owner directly: as a contact, they can message them in their own conversation.
 * Running out of the funds for visitor replies is lifted by a tip, which the visitor can give
 * themselves.
 */
const SHARE_REFUSALS: Record<string, { addOwner: boolean; tip?: boolean }> = {
  [ChatErrorType.ShareAttachmentTooLarge]: { addOwner: false },
  [ChatErrorType.ShareFileStorageExceeded]: { addOwner: true },
  [ChatErrorType.ShareFundingExhausted]: { addOwner: false, tip: true },
  [ChatErrorType.ShareHeterogeneousAgentUnsupported]: { addOwner: true },
  [ChatErrorType.ShareMessageLimitExceeded]: { addOwner: true },
  [ChatErrorType.SharePromptTooLong]: { addOwner: false },
  [ChatErrorType.ShareSpendLimitExceeded]: { addOwner: true },
};

/** What a visitor tips: the shared Agent, and the refused reply in their conversation a tip lets run again. */
export interface ShareRefusalTip {
  agentId: string;
  channelId: string;
  jobId: string;
}

export const isShareRefusal = (job: Pick<ChannelPublicJob, 'errorType' | 'status'>) =>
  job.status === 'failed' && !!job.errorType && Object.hasOwn(SHARE_REFUSALS, job.errorType);

/**
 * Replies a conversation shows as failure cards, without a shared Agent's refusals: the Agent's
 * own failure reply already explains each, so one refusal never reads twice.
 */
export const withoutShareRefusals = <Job extends Pick<ChannelPublicJob, 'errorType' | 'status'>>(
  detail: Pick<ChannelDetail, 'sharedAgentOwner'>,
  jobs: Job[],
) => (detail.sharedAgentOwner ? jobs.filter((job) => !isShareRefusal(job)) : jobs);

/**
 * The share refusal behind an Agent's failure reply (the job its `replyError` names) in a
 * conversation with another person's shared Agent: the owner whose contact card it offers, and
 * what a visitor tips when a tip lifts it (the Agent, plus the refused reply a tip lets run
 * again). Undefined in any other conversation or when the reply did not fail for a share limit.
 */
export const shareRefusalOf = (
  detail: Pick<ChannelDetail, 'jobs' | 'sharedAgentOwner'> & {
    channel: Pick<ChannelDetail['channel'], 'agentId' | 'id'>;
  },
  jobId: string,
): { errorType: string; owner?: ContactUserProfile; tip?: ShareRefusalTip } | undefined => {
  const owner = detail.sharedAgentOwner;
  if (!owner) return;
  const job = (detail.jobs ?? []).find((item) => item.id === jobId && isShareRefusal(item));
  if (!job?.errorType) return;
  const refusal = SHARE_REFUSALS[job.errorType];
  const agentId = refusal.tip ? detail.channel.agentId : undefined;
  return {
    errorType: job.errorType,
    ...(refusal.addOwner && { owner }),
    ...(agentId && { tip: { agentId, channelId: detail.channel.id, jobId: job.id } }),
  };
};
