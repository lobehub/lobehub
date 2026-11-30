import { and, eq, exists, isNotNull, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { channelMembers, channels } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { notTrashed } from '../../utils/softDelete';
import type { ChannelAddAgentInput } from './agent';
import { addAgentMember } from './agent';
import { ChannelError } from './error';
import { findOpenChannel, readOpenChannel } from './projectAccess';
import type { ChannelAgentPairAccess } from './types';
import { channelAgentPairKey } from './types';
import { readChannelView, viewerJobs } from './view';

interface Scope {
  userId: string;
  workspaceId: string | null;
}

const inScope = (workspaceId: string | null) =>
  workspaceId ? eq(channels.workspaceId, workspaceId) : isNull(channels.workspaceId);

/**
 * `channelId` if it is a group Channel the person is an active member of in this scope. Asked from
 * anywhere else (their own conversation with an Agent, one with another person, another
 * conversation between Agents), a conversation between Agents stays theirs alone.
 */
const groupOrigin = async (tx: Transaction, scope: Scope, channelId: string) => {
  const [row] = await tx
    .select({ id: channels.id })
    .from(channels)
    .innerJoin(channelMembers, eq(channelMembers.channelId, channels.id))
    .where(
      and(
        eq(channels.id, channelId),
        isNull(channels.agentId),
        isNull(channels.peerUserId),
        isNull(channels.agentPairKey),
        inScope(scope.workspaceId),
        eq(channelMembers.actorType, 'user'),
        eq(channelMembers.userId, scope.userId),
        eq(channelMembers.status, 'active'),
      ),
    )
    .limit(1);
  return row?.id ?? null;
};

/**
 * The conversation in which one of a person's Agents asks another (`channels.agentPairKey`): one
 * per pair, person and scope, opened by either Agent, plus one per group Channel the asking began
 * in (`originChannelId`), which that group's members read (`readAgentPairFromOrigin`). Its person
 * is the owner member, the execution identity of both Agents, and only watches. An existing
 * conversation opens as it is, with the environments its Agents already have; trashed, it stays
 * there.
 */
export const openAgentPair = async (
  tx: Transaction,
  scope: Scope,
  params: {
    agents: [ChannelAddAgentInput, ChannelAddAgentInput];
    /** Where the asking began. Only a group the person belongs to gives the pair to a group. */
    originChannelId?: string | null;
    title: string;
  },
): Promise<ChannelAgentPairAccess> => {
  const originId = params.originChannelId
    ? await groupOrigin(tx, scope, params.originChannelId)
    : null;
  const agentPairKey = channelAgentPairKey(
    params.agents[0].agentId,
    params.agents[1].agentId,
    originId,
  );
  const existing = await findAgentPair(tx, scope, agentPairKey);
  if (existing) return existing;

  // A concurrent open wins the unique index; reuse its row.
  const [channel] = await tx
    .insert(channels)
    .values({
      agentPairKey,
      agentPairOriginId: originId,
      title: params.title,
      userId: scope.userId,
      visibility: 'private',
      workspaceId: scope.workspaceId,
    })
    .onConflictDoNothing()
    .returning();
  if (!channel) {
    const opened = await findAgentPair(tx, scope, agentPairKey);
    if (opened) return opened;
    throw new ChannelError('CONFLICT', 'The conversation between Agents is unavailable');
  }
  const [member] = await tx
    .insert(channelMembers)
    .values({
      actorType: 'user',
      channelId: channel.id,
      lastReadSequence: 0,
      role: 'owner',
      userId: scope.userId,
    })
    .returning();
  const agents = [];
  for (const agent of params.agents) agents.push(await addAgentMember(tx, channel, member, agent));
  return { agents, channel, member };
};

const findAgentPair = async (
  tx: Transaction,
  { userId, workspaceId }: Scope,
  agentPairKey: string,
): Promise<ChannelAgentPairAccess | undefined> => {
  const [row] = await tx
    .select({ channel: channels, member: channelMembers })
    .from(channels)
    .innerJoin(channelMembers, eq(channelMembers.channelId, channels.id))
    .where(
      and(
        eq(channels.agentPairKey, agentPairKey),
        eq(channels.userId, userId),
        inScope(workspaceId),
        eq(channelMembers.actorType, 'user'),
        eq(channelMembers.userId, userId),
        eq(channelMembers.status, 'active'),
      ),
    )
    .limit(1);
  if (!row) return;
  const agents = await tx
    .select()
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, row.channel.id),
        eq(channelMembers.actorType, 'agent'),
        eq(channelMembers.status, 'active'),
      ),
    );
  return { ...row, agents };
};

const origins = alias(channels, 'agent_pair_origins');

/**
 * A conversation between Agents asked from a group the caller is an active member of, while
 * neither is in the trash. The group reads it as it reads the rest of the exchange, without
 * joining it: it stays out of their list, and only its owner writes, stops or deletes there.
 */
export const findAgentPairFromOrigin = async (
  tx: Transaction,
  userId: string,
  workspaceId: string | null,
  channelId: string,
) => {
  const [channel] = await tx
    .select()
    .from(channels)
    .where(
      and(
        eq(channels.id, channelId),
        isNotNull(channels.agentPairOriginId),
        notTrashed(channels.isDeleted),
        inScope(workspaceId),
        exists(
          tx
            .select({ id: channelMembers.id })
            .from(channelMembers)
            .innerJoin(origins, eq(origins.id, channelMembers.channelId))
            .where(
              and(
                eq(channelMembers.channelId, channels.agentPairOriginId),
                eq(channelMembers.actorType, 'user'),
                eq(channelMembers.userId, userId),
                eq(channelMembers.status, 'active'),
                notTrashed(origins.isDeleted),
              ),
            ),
        ),
      ),
    )
    .limit(1);
  return channel;
};

/** `detail` for a member of the group a conversation between Agents was asked from. */
export const readAgentPairFromOrigin = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId: string | null,
  channelId: string,
  options?: Parameters<typeof readChannelView>[2],
) =>
  db.transaction(async (tx) => {
    const channel = await findAgentPairFromOrigin(tx, userId, workspaceId, channelId);
    if (!channel) return;
    const view = await readChannelView(tx, channelId, options, userId);
    return {
      channel: { ...channel, canDelete: false },
      joined: false,
      ...view,
      jobs: viewerJobs(view.jobs, userId, () => false),
    };
  });

/**
 * A Channel the caller reads without being its member: an open project Channel, or a
 * conversation between Agents asked from a group they are in.
 */
export const findUnjoinedReadable = async (
  tx: Transaction,
  userId: string,
  workspaceId: string | null,
  channelId: string,
) =>
  (await findOpenChannel(tx, userId, workspaceId, channelId)) ??
  (await findAgentPairFromOrigin(tx, userId, workspaceId, channelId));

/** `detail` for a caller who is not a member; see {@link findUnjoinedReadable}. */
export const readUnjoinedChannel = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId: string | null,
  channelId: string,
  options?: Parameters<typeof readChannelView>[2],
) =>
  (await readAgentPairFromOrigin(db, userId, workspaceId, channelId, options)) ??
  readOpenChannel(db, userId, workspaceId, channelId, options);
