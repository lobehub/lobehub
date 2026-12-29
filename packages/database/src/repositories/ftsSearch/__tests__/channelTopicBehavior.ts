import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  agents,
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  messages,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import type { FtsSearchMessageResult, FtsSearchRepo } from '../index';

const ownerId = 'fts-channel-owner';
const memberId = 'fts-channel-member';
const outsiderId = 'fts-channel-outsider';
const guestId = 'fts-channel-guest';
const workspaceId = 'fts-channel-ws';
const otherWorkspaceId = 'fts-channel-ws-other';
const agentId = 'fts-channel-agent';
const otherAgentId = 'fts-channel-agent-other';
const personalAgentId = 'fts-channel-agent-personal';
const channelId = 'chn_fts_channel_ws';
const trashedChannelId = 'chn_fts_channel_trashed';
const otherWsChannelId = 'chn_fts_channel_other_ws';
const personalChannelId = 'chn_fts_channel_personal';

export interface FtsSearchChannelTopicBehaviorOptions {
  createRepo: (
    db: LobeChatDatabase,
    userId: string,
    workspaceId?: string,
    callerAgentVisibility?: 'private' | 'public' | null,
  ) => FtsSearchRepo;
  db: LobeChatDatabase;
}

/** Provider-neutral regression suite for readable `#` channel topics in Cmd+K search. */
export const describeFtsSearchChannelTopicBehavior = ({
  createRepo,
  db,
}: FtsSearchChannelTopicBehaviorOptions) => {
  describe('channel topic visibility', () => {
    const memberIdsByChannel: Record<string, Record<string, string>> = {};
    let sequence = 0;

    const addChannelRun = async ({
      agent = agentId,
      channel,
      content,
      id,
      messageContent,
      messageId,
      senderId,
      title,
      topicIsDeleted = false,
      userId,
      workspace,
    }: {
      agent?: string;
      channel: string;
      content?: string;
      id: string;
      messageContent?: string;
      messageId?: string;
      senderId?: string;
      title?: string | null;
      topicIsDeleted?: boolean;
      userId: string;
      workspace?: string;
    }) => {
      await db.insert(topics).values({
        agentId: agent,
        content,
        deletedAt: topicIsDeleted ? new Date() : null,
        id,
        isDeleted: topicIsDeleted,
        senderId,
        title,
        trigger: 'channel',
        userId,
        workspaceId: workspace,
      });

      const channelMembersMap = memberIdsByChannel[channel];
      sequence += 1;
      const [channelMessage] = await db
        .insert(channelMessages)
        .values({
          channelId: channel,
          content: id,
          requestKey: `req-${id}-${sequence}`,
          routingStatus: 'assigned',
          sequence,
          userId: senderId ?? userId,
        })
        .returning();
      await db.insert(channelJobs).values({
        channelId: channel,
        memberId: channelMembersMap.agent,
        messageId: channelMessage.id,
        requesterMemberId: channelMembersMap[senderId ?? userId] ?? channelMembersMap[userId],
        topicId: id,
      });

      if (messageId && messageContent) {
        await db.insert(messages).values({
          agentId: agent,
          content: messageContent,
          id: messageId,
          role: 'assistant',
          topicId: id,
          userId,
          workspaceId: workspace,
        });
      }
    };

    const setChannelMemberStatus = (channel: string, userId: string, status: 'active' | 'left') =>
      db
        .update(channelMembers)
        .set({ status })
        .where(and(eq(channelMembers.channelId, channel), eq(channelMembers.userId, userId)));

    const searchIds = async (
      repo: FtsSearchRepo,
      type: 'message' | 'topic',
      query: string,
      agentFilter?: string,
    ) =>
      (
        await repo.search({
          agentId: agentFilter,
          limitPerType: 30,
          query,
          type,
        })
      ).map((item) => item.id);

    beforeEach(async () => {
      sequence = 0;
      await db.delete(channels);
      await db.delete(users);
      await db
        .insert(users)
        .values([{ id: ownerId }, { id: memberId }, { id: outsiderId }, { id: guestId }]);
      await db.insert(workspaces).values([
        { id: workspaceId, name: 'Main WS', primaryOwnerId: ownerId, slug: workspaceId },
        {
          id: otherWorkspaceId,
          name: 'Other WS',
          primaryOwnerId: ownerId,
          slug: otherWorkspaceId,
        },
      ]);
      await db.insert(workspaceMembers).values([
        { role: 'owner', userId: ownerId, workspaceId },
        { role: 'member', userId: memberId, workspaceId },
        { role: 'member', userId: outsiderId, workspaceId },
        { role: 'member', userId: guestId, workspaceId },
        { role: 'owner', userId: ownerId, workspaceId: otherWorkspaceId },
      ]);
      await db.insert(agents).values([
        { id: agentId, userId: ownerId, visibility: 'public', workspaceId },
        { id: otherAgentId, userId: ownerId, visibility: 'public', workspaceId },
        { id: personalAgentId, userId: ownerId },
      ]);
      await db.insert(channels).values([
        { id: channelId, title: 'eng', userId: ownerId, workspaceId },
        {
          deletedAt: new Date(),
          id: trashedChannelId,
          isDeleted: true,
          title: 'deleted',
          userId: ownerId,
          workspaceId,
        },
        {
          id: otherWsChannelId,
          title: 'other',
          userId: ownerId,
          workspaceId: otherWorkspaceId,
        },
        { id: personalChannelId, title: 'personal', userId: ownerId },
      ]);

      const seedMembers = async (
        channel: string,
        memberAgentId: string,
        userRows: Array<{ role: 'member' | 'owner'; userId: string }>,
      ) => {
        const inserted = await db
          .insert(channelMembers)
          .values([
            ...userRows.map((row) => ({ actorType: 'user' as const, channelId: channel, ...row })),
            {
              actorType: 'agent' as const,
              agentId: memberAgentId,
              channelId: channel,
              config: {},
              name: 'Agent',
            },
          ])
          .returning();
        const map: Record<string, string> = {};
        for (const row of inserted) map[row.userId ?? 'agent'] = row.id;
        memberIdsByChannel[channel] = map;
      };

      await seedMembers(channelId, agentId, [
        { role: 'owner', userId: ownerId },
        { role: 'member', userId: memberId },
        { role: 'member', userId: outsiderId },
        { role: 'member', userId: guestId },
      ]);
      await seedMembers(trashedChannelId, agentId, [
        { role: 'owner', userId: ownerId },
        { role: 'member', userId: memberId },
      ]);
      await seedMembers(otherWsChannelId, agentId, [{ role: 'owner', userId: ownerId }]);
      await seedMembers(personalChannelId, personalAgentId, [{ role: 'owner', userId: ownerId }]);
    });

    afterEach(async () => {
      await db.delete(channels);
      await db.delete(users);
    });

    it('exposes readable workspace channel topics and messages while blocking outsiders, trashed/orphan runs, non-channel visitor rows, and cross-workspace runs', async () => {
      await addChannelRun({
        channel: channelId,
        id: 'tpc-member-titled',
        messageContent: 'kestrel member reply',
        messageId: 'msg-member-titled',
        title: 'kestrel member run',
        userId: memberId,
        workspace: workspaceId,
      });
      await addChannelRun({
        channel: channelId,
        content: 'kestrel untitled body',
        id: 'tpc-member-untitled',
        messageContent: 'kestrel untitled message',
        messageId: 'msg-member-untitled',
        title: null,
        userId: memberId,
        workspace: workspaceId,
      });
      await addChannelRun({
        channel: channelId,
        id: 'tpc-guest-run',
        messageContent: 'kestrel guest reply',
        messageId: 'msg-guest-run',
        senderId: guestId,
        title: 'kestrel guest run',
        userId: ownerId,
        workspace: workspaceId,
      });
      await addChannelRun({
        channel: trashedChannelId,
        id: 'tpc-trashed-channel',
        messageContent: 'kestrel trashed channel reply',
        messageId: 'msg-trashed-channel',
        title: 'kestrel trashed channel',
        userId: ownerId,
        workspace: workspaceId,
      });
      await addChannelRun({
        channel: channelId,
        id: 'tpc-trashed-topic',
        messageContent: 'kestrel trashed topic reply',
        messageId: 'msg-trashed-topic',
        title: 'kestrel trashed topic',
        topicIsDeleted: true,
        userId: ownerId,
        workspace: workspaceId,
      });
      await addChannelRun({
        channel: otherWsChannelId,
        id: 'tpc-other-ws',
        messageContent: 'kestrel other ws reply',
        messageId: 'msg-other-ws',
        title: 'kestrel other ws',
        userId: ownerId,
        workspace: otherWorkspaceId,
      });
      await addChannelRun({
        agent: personalAgentId,
        channel: personalChannelId,
        id: 'tpc-personal-leak',
        messageContent: 'kestrel personal reply',
        messageId: 'msg-personal-leak',
        title: 'kestrel personal',
        userId: ownerId,
      });

      // Orphan channel topic (no channel_jobs row) and non-channel share-visitor topics.
      await db.insert(topics).values([
        {
          agentId,
          id: 'tpc-orphan-channel',
          title: 'kestrel orphan channel',
          trigger: 'channel',
          userId: ownerId,
          workspaceId,
        },
        {
          agentId,
          id: 'tpc-share-visitor',
          senderId: guestId,
          title: 'kestrel share visitor',
          trigger: 'share',
          userId: ownerId,
          workspaceId,
        },
        {
          agentId,
          id: 'tpc-null-visitor',
          senderId: guestId,
          title: 'kestrel null visitor',
          trigger: null,
          userId: ownerId,
          workspaceId,
        },
        {
          agentId,
          id: 'tpc-regular',
          title: 'kestrel regular',
          trigger: 'chat',
          userId: ownerId,
          workspaceId,
        },
      ]);
      await db.insert(messages).values([
        {
          agentId,
          content: 'kestrel orphan channel message',
          id: 'msg-orphan-channel',
          role: 'assistant',
          topicId: 'tpc-orphan-channel',
          userId: ownerId,
          workspaceId,
        },
        {
          agentId,
          content: 'kestrel share visitor message',
          id: 'msg-share-visitor',
          role: 'assistant',
          topicId: 'tpc-share-visitor',
          userId: ownerId,
          workspaceId,
        },
        {
          agentId,
          content: 'kestrel null visitor message',
          id: 'msg-null-visitor',
          role: 'assistant',
          topicId: 'tpc-null-visitor',
          userId: ownerId,
          workspaceId,
        },
        {
          agentId,
          content: 'kestrel regular message',
          id: 'msg-regular',
          role: 'assistant',
          topicId: 'tpc-regular',
          userId: ownerId,
          workspaceId,
        },
        {
          agentId,
          content: 'kestrel topicless message',
          id: 'msg-topicless',
          role: 'assistant',
          topicId: null,
          userId: ownerId,
          workspaceId,
        },
      ]);

      const ownerRepo = createRepo(db, ownerId, workspaceId);
      const memberRepo = createRepo(db, memberId, workspaceId);
      const outsiderRepo = createRepo(db, outsiderId, workspaceId);

      // Owner sees own regular topic, member runs (agent owner), and active guest run.
      expect((await searchIds(ownerRepo, 'topic', 'kestrel')).sort()).toEqual([
        'tpc-guest-run',
        'tpc-member-titled',
        'tpc-member-untitled',
        'tpc-regular',
      ]);
      const ownerMessages = (await ownerRepo.search({
        limitPerType: 30,
        query: 'kestrel',
        type: 'message',
      })) as FtsSearchMessageResult[];
      expect(ownerMessages.map((item) => item.id).sort()).toEqual([
        'msg-guest-run',
        'msg-member-titled',
        'msg-member-untitled',
        'msg-regular',
        'msg-topicless',
      ]);
      expect(
        ownerMessages.find((item) => item.id === 'msg-member-untitled')?.topicTitle,
      ).toBeNull();

      // Agent filter scopes channel hits accurately.
      expect((await searchIds(ownerRepo, 'topic', 'kestrel', agentId)).sort()).toEqual([
        'tpc-guest-run',
        'tpc-member-titled',
        'tpc-member-untitled',
        'tpc-regular',
      ]);
      expect(await searchIds(ownerRepo, 'topic', 'kestrel', otherAgentId)).toEqual([]);
      expect(await searchIds(ownerRepo, 'message', 'kestrel', otherAgentId)).toEqual([]);

      // Requester keeps seeing their own runs even after leaving the channel.
      await setChannelMemberStatus(channelId, memberId, 'left');
      expect((await searchIds(memberRepo, 'topic', 'kestrel')).sort()).toEqual([
        'tpc-member-titled',
        'tpc-member-untitled',
        'tpc-regular',
      ]);
      expect((await searchIds(memberRepo, 'message', 'kestrel')).sort()).toEqual([
        'msg-member-titled',
        'msg-member-untitled',
        'msg-regular',
        'msg-topicless',
      ]);

      // Outsider who is an active channel & workspace member sees none of the channel runs.
      expect(await searchIds(outsiderRepo, 'topic', 'kestrel')).toEqual(['tpc-regular']);
      expect((await searchIds(outsiderRepo, 'message', 'kestrel')).sort()).toEqual([
        'msg-regular',
        'msg-topicless',
      ]);

      // Leaving the channel hides guest runs from the agent owner while keeping ordinary runs.
      await setChannelMemberStatus(channelId, ownerId, 'left');
      expect((await searchIds(ownerRepo, 'topic', 'kestrel')).sort()).toEqual([
        'tpc-member-titled',
        'tpc-member-untitled',
        'tpc-regular',
      ]);
      expect((await searchIds(ownerRepo, 'message', 'kestrel')).sort()).toEqual([
        'msg-member-titled',
        'msg-member-untitled',
        'msg-regular',
        'msg-topicless',
      ]);
    });

    it('supports personal-space readable channel topics and guest runs without cross-space leaks', async () => {
      await addChannelRun({
        agent: personalAgentId,
        channel: personalChannelId,
        id: 'tpc-pers-own',
        messageContent: 'kestrel personal own reply',
        messageId: 'msg-pers-own',
        title: 'kestrel personal own',
        userId: ownerId,
      });
      await addChannelRun({
        agent: personalAgentId,
        channel: personalChannelId,
        id: 'tpc-pers-guest',
        messageContent: 'kestrel personal guest reply',
        messageId: 'msg-pers-guest',
        senderId: guestId,
        title: 'kestrel personal guest',
        userId: ownerId,
      });
      await addChannelRun({
        channel: channelId,
        id: 'tpc-ws-only',
        messageContent: 'kestrel workspace only reply',
        messageId: 'msg-ws-only',
        title: 'kestrel workspace only',
        userId: ownerId,
        workspace: workspaceId,
      });
      await db.insert(messages).values({
        agentId: personalAgentId,
        content: 'kestrel personal topicless message',
        id: 'msg-pers-topicless',
        role: 'assistant',
        topicId: null,
        userId: ownerId,
      });

      const personalRepo = createRepo(db, ownerId);
      const workspaceRepo = createRepo(db, ownerId, workspaceId);

      expect((await searchIds(personalRepo, 'topic', 'kestrel')).sort()).toEqual([
        'tpc-pers-guest',
        'tpc-pers-own',
      ]);
      expect((await searchIds(personalRepo, 'message', 'kestrel')).sort()).toEqual([
        'msg-pers-guest',
        'msg-pers-own',
        'msg-pers-topicless',
      ]);
      expect(await searchIds(workspaceRepo, 'topic', 'kestrel')).toEqual(['tpc-ws-only']);
      expect(await searchIds(workspaceRepo, 'message', 'kestrel')).toEqual(['msg-ws-only']);

      await setChannelMemberStatus(personalChannelId, ownerId, 'left');
      expect(await searchIds(personalRepo, 'topic', 'kestrel')).toEqual(['tpc-pers-own']);
      expect((await searchIds(personalRepo, 'message', 'kestrel')).sort()).toEqual([
        'msg-pers-own',
        'msg-pers-topicless',
      ]);
    });

    it('fails closed when callerAgentVisibility is public', async () => {
      await addChannelRun({
        channel: channelId,
        id: 'tpc-pub-ws-own',
        messageContent: 'kestrel pub ws own',
        messageId: 'msg-pub-ws-own',
        title: 'kestrel pub ws own',
        userId: ownerId,
        workspace: workspaceId,
      });
      await addChannelRun({
        channel: channelId,
        id: 'tpc-pub-ws-guest',
        messageContent: 'kestrel pub ws guest',
        messageId: 'msg-pub-ws-guest',
        senderId: guestId,
        title: 'kestrel pub ws guest',
        userId: ownerId,
        workspace: workspaceId,
      });
      await addChannelRun({
        agent: personalAgentId,
        channel: personalChannelId,
        id: 'tpc-pub-pers-own',
        messageContent: 'kestrel pub pers own',
        messageId: 'msg-pub-pers-own',
        title: 'kestrel pub pers own',
        userId: ownerId,
      });

      const publicWsOwner = createRepo(db, ownerId, workspaceId, 'public');
      const publicPersonalOwner = createRepo(db, ownerId, undefined, 'public');

      expect(await searchIds(publicWsOwner, 'topic', 'kestrel')).toEqual([]);
      expect(await searchIds(publicWsOwner, 'message', 'kestrel')).toEqual([]);
      expect(await searchIds(publicPersonalOwner, 'topic', 'kestrel')).toEqual([]);
      expect(await searchIds(publicPersonalOwner, 'message', 'kestrel')).toEqual([]);
    });
  });
};
