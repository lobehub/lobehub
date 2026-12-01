import type { ChannelDetail, ChannelListItem } from '@lobechat/types';

import { isTrpcErrorCode } from '@/utils/trpcError';

/** Retain content during transport failures, but hide it once access is revoked. */
export const visibleChannelDetail = (cached: ChannelDetail | undefined, error: unknown) =>
  isTrpcErrorCode(error, 'NOT_FOUND') ||
  isTrpcErrorCode(error, 'FORBIDDEN') ||
  isTrpcErrorCode(error, 'UNAUTHORIZED')
    ? undefined
    : cached;

/**
 * Any member of an open Channel may invite people; Agents follow `invitesOwnAgentsOnly`. Archived
 * Channels take no new members until reopened. Inviting from a direct conversation starts a new
 * group instead of joining it.
 */
export const canInviteMembers = (
  channel: Pick<ChannelListItem, 'canDelete' | 'canInvite' | 'status'>,
) => (channel.canInvite ?? channel.canDelete) && channel.status !== 'archived';

/**
 * A plain member brings in only Agents they own and, in a project Channel, only the project's;
 * admins add any Agent they can use. The server enforces the same rule.
 */
export const invitesOwnAgentsOnly = (channel: Pick<ChannelListItem, 'canDelete'>) =>
  !channel.canDelete;
