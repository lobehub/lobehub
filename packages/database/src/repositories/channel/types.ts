import type { ChannelMemberRole } from '@lobechat/types';

import type { ChannelItem, ChannelMemberItem } from '../../schemas';

export interface ChannelAccess {
  channel: ChannelItem;
  /** The caller's own human member row. */
  member: ChannelMemberItem;
}

export interface ChannelWriteOptions {
  /** Lets a write through while the channel is archived; archived channels are read-only. */
  allowArchived?: boolean;
  /** Lets owners and admins act on a channel that sits in the recycle bin. */
  allowTrashed?: boolean;
  /** A caller who is not a member yet joins an open project Channel first (see `projectAccess`). */
  joinOpen?: boolean;
  minRole?: ChannelMemberRole;
}

/** A conversation between two of the caller's Agents, with their active Agent members. */
export interface ChannelAgentPairAccess extends ChannelAccess {
  agents: ChannelMemberItem[];
}

/**
 * `channels.agentPairKey`: the same for either Agent asking. One asked from a group Channel is
 * that group's own (`agentA:agentB@<groupId>`), so its members read only what was asked there.
 */
export const channelAgentPairKey = (
  agentId: string,
  otherAgentId: string,
  originChannelId?: string | null,
) => {
  if (agentId === otherAgentId) throw new Error('A conversation between Agents needs two Agents');
  const pair = [agentId, otherAgentId].sort().join(':');
  return originChannelId ? `${pair}@${originChannelId}` : pair;
};
