import type { ShareVisibility } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, asc, eq, sql } from 'drizzle-orm';

import { agents, chatGroups, chatGroupsAgents, topics, topicShares } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { isListedMembership } from '../utils/groupMembership';
import {
  normalizeInboxAgentAvatar,
  normalizeInboxAgentMeta,
  normalizeInboxAgentTitle,
} from '../utils/inboxAgent';
import { notTrashed } from '../utils/softDelete';
import { buildWorkspaceWhere } from '../utils/workspace';

export type TopicShareData = NonNullable<
  Awaited<ReturnType<(typeof TopicShareModel)['findByShareId']>>
>;

export class TopicShareModel {
  private userId: string;
  private db: LobeChatDatabase;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.db = db;
    this.workspaceId = workspaceId;
  }

  // topic_shares.visibility is share semantics ('private' | 'link'), not the
  // workspace row-visibility ('public' | 'private') — pass only the scope
  // columns so buildWorkspaceWhere never filters on it.
  private ownership = () =>
    buildWorkspaceWhere(
      { userId: this.userId, workspaceId: this.workspaceId },
      { userId: topicShares.userId, workspaceId: topicShares.workspaceId },
    );

  /**
   * Create or get existing share for a topic.
   * Each topic can only have one share record (enforced by unique constraint).
   * If record already exists, returns the existing one.
   */
  create = async (topicId: string, visibility: ShareVisibility = 'private') => {
    // First verify the topic belongs to the user (or workspace).
    const topic = await this.db.query.topics.findFirst({
      where: and(
        eq(topics.id, topicId),
        buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, topics),
      ),
    });

    if (!topic) {
      throw new Error('Topic not found or not owned by user');
    }

    const [result] = await this.db
      .insert(topicShares)
      .values({
        topicId,
        // Keep the topic creator as the share owner even when a workspace
        // admin manages the share — downstream access checks treat this
        // column as ownerId for private-share visibility.
        userId: topic.userId,
        visibility,
        workspaceId: this.workspaceId ?? null,
      })
      .onConflictDoNothing({ target: topicShares.topicId })
      .returning();

    // If conflict occurred, return existing record
    if (!result) {
      return this.getByTopicId(topicId);
    }

    return result;
  };

  /**
   * Update share visibility
   */
  updateVisibility = async (topicId: string, visibility: ShareVisibility) => {
    const [result] = await this.db
      .update(topicShares)
      .set({ updatedAt: new Date(), visibility })
      .where(and(eq(topicShares.topicId, topicId), this.ownership()))
      .returning();

    return result || null;
  };

  /**
   * Delete a share by topic ID
   */
  deleteByTopicId = async (topicId: string) => {
    return this.db
      .delete(topicShares)
      .where(and(eq(topicShares.topicId, topicId), this.ownership()));
  };

  /**
   * Get share info by topic ID (for the owner)
   */
  getByTopicId = async (topicId: string) => {
    const result = await this.db
      .select({
        id: topicShares.id,
        topicId: topicShares.topicId,
        userId: topicShares.userId,
        visibility: topicShares.visibility,
      })
      .from(topicShares)
      .where(and(eq(topicShares.topicId, topicId), this.ownership()))
      .limit(1);

    return result[0] || null;
  };

  /**
   * Find shared topic by share ID.
   * Returns share info including ownerId for permission checking by caller.
   */
  static findByShareId = async (db: LobeChatDatabase, shareId: string) => {
    const result = await db
      .select({
        agentAvatar: agents.avatar,
        agentBackgroundColor: agents.backgroundColor,
        agentId: topics.agentId,
        agentMarketIdentifier: agents.marketIdentifier,
        agentName: agents.name,
        agentSlug: agents.slug,
        agentTitle: agents.title,
        groupAvatar: chatGroups.avatar,
        groupBackgroundColor: chatGroups.backgroundColor,
        groupCreatedAt: chatGroups.createdAt,
        groupId: topics.groupId,
        groupTitle: chatGroups.title,
        groupUpdatedAt: chatGroups.updatedAt,
        groupUserId: chatGroups.userId,
        ownerId: topicShares.userId,
        shareId: topicShares.id,
        title: topics.title,
        topicId: topics.id,
        visibility: topicShares.visibility,
        workspaceId: topicShares.workspaceId,
      })
      .from(topicShares)
      // A share is resolved with no user scope at all (that is the point of a
      // public link), so it never passes through `buildWorkspaceWhere` and has
      // to carry the recycle-bin gate itself: a trashed topic keeps its
      // `topic_shares` row and its messages until purge, and without this an
      // anonymous visitor could keep reading a deleted conversation.
      .innerJoin(topics, and(eq(topicShares.topicId, topics.id), notTrashed(topics.isDeleted)))
      .leftJoin(agents, eq(topics.agentId, agents.id))
      .leftJoin(chatGroups, eq(topics.groupId, chatGroups.id))
      .where(eq(topicShares.id, shareId))
      .limit(1);

    if (!result[0]) return null;

    const share = result[0];

    // Fetch group members if this is a group topic
    let groupMembers:
      | {
          avatar: string | null;
          backgroundColor: string | null;
          id: string;
          name: string | null;
          title: string | null;
        }[]
      | undefined;
    if (share.groupId) {
      const members = await db
        .select({
          avatar: agents.avatar,
          backgroundColor: agents.backgroundColor,
          id: agents.id,
          name: agents.name,
          slug: agents.slug,
          title: agents.title,
        })
        .from(chatGroupsAgents)
        .innerJoin(agents, eq(chatGroupsAgents.agentId, agents.id))
        .where(and(eq(chatGroupsAgents.chatGroupId, share.groupId), isListedMembership()))
        .orderBy(asc(chatGroupsAgents.order))
        .limit(4);

      groupMembers = members.map(({ slug, ...member }) =>
        normalizeInboxAgentMeta(member, { slug }),
      );
    }

    return {
      ...share,
      agentAvatar: normalizeInboxAgentAvatar(share.agentAvatar, {
        slug: share.agentSlug,
      }),
      agentTitle: normalizeInboxAgentTitle(share.agentTitle, {
        slug: share.agentSlug,
      }),
      groupMembers,
    };
  };

  /**
   * Increment page view count for a share.
   * Should be called after permission check passes.
   */
  static incrementPageViewCount = async (db: LobeChatDatabase, shareId: string) => {
    await db
      .update(topicShares)
      .set({ pageViewCount: sql`${topicShares.pageViewCount} + 1` })
      .where(eq(topicShares.id, shareId));
  };

  /**
   * Find shared topic by share ID with visibility check.
   * Throws TRPCError if access is denied.
   */
  static findByShareIdWithAccessCheck = async (
    db: LobeChatDatabase,
    shareId: string,
    accessUserId?: string,
  ): Promise<TopicShareData> => {
    const share = await TopicShareModel.findByShareId(db, shareId);

    if (!share) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Share not found' });
    }

    const isOwner = accessUserId && share.ownerId === accessUserId;

    // Only check visibility for non-owners
    // 'private' - only the share creator can view, even inside a workspace
    // 'link' - anyone with the link can view
    if (!isOwner && share.visibility === 'private') {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'This share is private' });
    }

    return share;
  };
}
