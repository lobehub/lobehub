import type { ChatTopicStatus } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, count, desc, eq, ilike, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';

import { TopicModel } from '@/database/models/topic';
import { newTopicMetadata } from '@/database/models/topic/create';
import { agentsToSessions, messages, topics, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { idGenerator } from '@/database/utils/idGenerator';
import { notShareVisitorTopic } from '@/database/utils/shareVisitor';
import { topicLiveStatus } from '@/database/utils/topicRunStartedAt';
import { notChannelTopic } from '@/database/utils/topicVisibility';
import { admitsNewTopics } from '@/server/modules/GoAgentRuntime/admission';
import {
  assertCanUseTopicTargets,
  canViewTopic,
  createConversationViewFilter,
  topicViewRef,
} from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import { resolveContext } from '@/server/routers/lambda/_helpers/resolveContext';
import { assertCreatorTopicTargets } from '@/server/routers/lambda/_helpers/shareVisitorTargetGuard';
import { redactTopicMetadata } from '@/server/routers/lambda/_helpers/topicMetadataAccess';
import { TrashService } from '@/server/services/trash';

import { BaseService } from '../common/base.service';
import { processPaginationConditions } from '../helpers/pagination';
import { projectPublicTopic, projectPublicUser } from '../helpers/public-fields';
import {
  type TopicCreateRequest,
  type TopicListQuery,
  type TopicListResponse,
  type TopicResponse,
  TopicUpdateMetadataSchema,
  type TopicUpdateRequest,
} from '../types/topic.type';

interface TopicStatusOptions {
  /**
   * Report `status` the way the app's topic lists show it (see
   * `topicLiveStatus`) instead of the persisted column, which stays `active`
   * for a run the server started on its own.
   */
  liveStatus?: boolean;
}

interface TopicListOptions extends TopicStatusOptions {
  /** Only topics whose live status is one of these. */
  statuses?: ChatTopicStatus[];
}

export class TopicService extends BaseService {
  constructor(db: LobeChatDatabase, userId: string | null, workspaceId?: string) {
    super(db, userId, workspaceId);
  }

  private get guardCtx() {
    return { db: this.db, userId: this.userId, workspaceId: this.workspaceId };
  }

  /** `topics.status`, or the live status when the caller asked for it. */
  private statusColumn(liveStatus?: boolean) {
    return sql<ChatTopicStatus | null>`${liveStatus ? topicLiveStatus(this.db) : topics.status}`;
  }

  /**
   * The topics of one agent, matched as the app's own list matches them
   * (`TopicModel.query`): by `topics.agentId`, plus legacy rows that carry only
   * the session this agent alone is linked to. `undefined` when the caller has no
   * such agent.
   */
  private async buildAgentTopicsWhere(agentId: string) {
    try {
      const context = await resolveContext({ agentId }, this.db, this.userId, this.workspaceId);
      if (!context.agentId) return;

      return or(
        eq(topics.agentId, context.agentId),
        context.sessionId
          ? and(isNull(topics.agentId), eq(topics.sessionId, context.sessionId))
          : undefined,
      );
    } catch (error) {
      // Not an agent of this scope, or a group session's id.
      if (error instanceof TRPCError && ['BAD_REQUEST', 'NOT_FOUND'].includes(error.code)) return;
      throw error;
    }
  }

  /**
   * Get topic list (supports filtering by agent/group). Share visitors' and
   * Channel run topics are left out whatever the filter, as `TopicModel.query`
   * does by default. `includeTriggers: ['channel']` does not bring them back: who
   * may read a Channel run depends on the Channel, which this list does not check.
   * @param request Query parameters
   * @param options How to read and filter the status; not part of the REST query
   * @returns Topic list
   */
  async getTopics(
    request: TopicListQuery,
    { liveStatus, statuses }: TopicListOptions = {},
  ): Promise<TopicListResponse> {
    try {
      // Permission check
      const permissionResult = await this.resolveOperationPermission('TOPIC_READ');

      if (!permissionResult.isPermitted) {
        throw this.createAuthorizationError(permissionResult.message || '没有权限访问话题列表');
      }

      // Build query conditions
      const conditions = [notShareVisitorTopic(), notChannelTopic()];

      // Add permission-related query conditions
      const permissionWhere = this.buildPermissionWhere(topics, permissionResult.condition);
      if (permissionWhere) conditions.push(permissionWhere);

      // Filter by groupId first
      if (request.groupId) {
        conditions.push(eq(topics.groupId, request.groupId));
      } else if (request.agentId) {
        const agentWhere = await this.buildAgentTopicsWhere(request.agentId);
        if (!agentWhere) return { topics: [], total: 0 };
        conditions.push(agentWhere);
      } else if (request.isInbox) {
        // inbox: sessionId is null, groupId is null, and agentId is null
        conditions.push(isNull(topics.sessionId));
        conditions.push(isNull(topics.groupId));
        conditions.push(isNull(topics.agentId));
      }

      // includeTriggers takes precedence over excludeTriggers when both are provided
      if (request.includeTriggers && request.includeTriggers.length > 0) {
        conditions.push(inArray(topics.trigger, request.includeTriggers));
      } else if (request.excludeTriggers && request.excludeTriggers.length > 0) {
        // `NOT IN` is never true for NULL: keep the topics without a trigger explicitly
        conditions.push(
          or(isNull(topics.trigger), notInArray(topics.trigger, request.excludeTriggers)),
        );
      }

      if (statuses && statuses.length > 0) {
        conditions.push(inArray(topicLiveStatus(this.db), statuses));
      }

      // If keyword is provided, add fuzzy search condition on title
      if (request.keyword) {
        conditions.push(ilike(topics.title, `%${request.keyword}%`));
      }

      // Unified query path with concurrent count/list
      const { limit, offset } = processPaginationConditions(request);
      const whereExpr = and(...conditions);

      // Build base list query
      const baseListQuery = this.db
        .select({
          // Counted per returned row. Joining and grouping messages counted those of every topic
          // the account has before the page was cut.
          messageCount: sql<number>`(${this.db
            .select({ value: count() })
            .from(messages)
            .where(eq(messages.topicId, topics.id))})`.mapWith(Number),
          status: this.statusColumn(liveStatus),
          topic: topics,
          user: users,
        })
        .from(topics)
        .innerJoin(users, eq(topics.userId, users.id))
        .orderBy(desc(topics.favorite), desc(topics.createdAt))
        .where(whereExpr);

      // Pagination parameters
      const listQuery = limit ? baseListQuery.limit(limit).offset(offset!) : baseListQuery;

      // Build count query
      const countQuery = this.db.select({ count: count() }).from(topics).where(whereExpr);

      const [result, [countResult]] = await Promise.all([listQuery, countQuery]);

      // Workspace ownership is not authorization: every member's topics match it,
      // so keep only those the caller may `view`. Each row carries its own topic,
      // so its visibility decides without re-reading it. `total` still counts
      // the dropped rows, as the offset pages over the unfiltered list: it is an
      // upper bound, and a page may come back shorter than `pageSize`.
      const visible = await createConversationViewFilter(
        this.guardCtx,
        result.map((item) => topicViewRef(item.topic)),
      );

      const rows = result.filter((item) => visible(topicViewRef(item.topic)));
      const readable = await redactTopicMetadata(
        this.guardCtx,
        rows.map((item) => item.topic),
      );

      return {
        topics: rows.map((item, index) => ({
          ...projectPublicTopic(readable[index]),
          messageCount: item.messageCount,
          status: item.status,
          user: projectPublicUser(item.user),
        })),
        total: countResult.count,
      };
    } catch (error) {
      this.handleServiceError(error, '获取话题列表');
    }
  }

  /**
   * Read a topic by a caller-supplied id. Besides RBAC and the workspace
   * ownership WHERE (which matches every member's topic), the caller must be
   * able to `view` it — decided from the row just read, never a second read.
   */
  async getTopicById(
    topicId: string,
    { liveStatus }: TopicStatusOptions = {},
  ): Promise<TopicResponse> {
    return this.readTopic(topicId, { checkView: true, liveStatus });
  }

  /**
   * Read back a topic this request has just written, when that write already
   * established `view` or more: one the caller created (create, clone, fork,
   * branch, import), or one it passed `use` on. The `view` check would only
   * repeat the guard's queries.
   */
  async getWrittenTopic(topicId: string): Promise<TopicResponse> {
    return this.readTopic(topicId, { checkView: false });
  }

  private async readTopic(
    topicId: string,
    { checkView, liveStatus }: TopicStatusOptions & { checkView: boolean },
  ): Promise<TopicResponse> {
    try {
      // Permission check
      const permissionResult = await this.resolveOperationPermission('TOPIC_READ', {
        targetTopicId: topicId,
      });

      if (!permissionResult.isPermitted) {
        throw this.createAuthorizationError(permissionResult.message || '没有权限访问该话题');
      }

      // Build query conditions
      const whereConditions = [eq(topics.id, topicId)];

      // Apply permission conditions
      const permissionWhere = this.buildPermissionWhere(topics, permissionResult.condition);
      if (permissionWhere) whereConditions.push(permissionWhere);

      const [result] = await this.db
        .select({
          messageCount: count(messages.id),
          status: this.statusColumn(liveStatus),
          topic: topics,
          user: users,
        })
        .from(topics)
        .leftJoin(messages, eq(topics.id, messages.topicId))
        .innerJoin(users, eq(topics.userId, users.id))
        .where(and(...whereConditions))
        .groupBy(topics.id, users.id)
        .limit(1);

      if (!result) {
        throw this.createNotFoundError('话题不存在');
      }

      if (checkView && !(await canViewTopic(this.guardCtx, result.topic))) {
        throw this.createAuthorizationError('没有权限访问该话题');
      }

      const [topic] = await redactTopicMetadata(this.guardCtx, [result.topic]);

      return {
        ...projectPublicTopic(topic),
        messageCount: result.messageCount,
        status: result.status,
        user: projectPublicUser(result.user),
      };
    } catch (error) {
      return this.handleServiceError(error, '获取话题');
    }
  }

  /**
   * Create a new topic
   * @param payload Create parameters
   * @returns Created topic info
   */
  async createTopic(payload: TopicCreateRequest): Promise<TopicResponse> {
    try {
      const { agentId, groupId, title, favorite, clientId } = payload;

      // When agentId is provided, reverse-lookup sessionId
      let effectiveSessionId: string | null = null;

      if (!effectiveSessionId && agentId) {
        const [relation] = await this.db
          .select({ sessionId: agentsToSessions.sessionId })
          .from(agentsToSessions)
          .where(
            and(eq(agentsToSessions.agentId, agentId), this.buildWorkspaceWhere(agentsToSessions)),
          )
          .limit(1);

        effectiveSessionId = relation?.sessionId ?? null;
      }

      const permissionResult = await this.resolveOperationPermission(
        'TOPIC_CREATE',
        effectiveSessionId ? { targetSessionId: effectiveSessionId } : undefined,
      );

      if (!permissionResult.isPermitted) {
        throw this.createAuthorizationError(permissionResult.message || '无权创建话题');
      }

      const id = idGenerator('topics');
      const [newTopic] = await this.db
        .insert(topics)
        .values({
          agentId: agentId ?? null,
          clientId: clientId ?? null,
          favorite: favorite ?? false,
          groupId: groupId ?? null,
          id,
          metadata: newTopicMetadata(this.guardCtx, {
            agentId,
            followAgentEngine: await admitsNewTopics(),
            groupId,
            id,
          }),
          sessionId: effectiveSessionId,
          title,
          ...this.buildWorkspacePayload({}),
        })
        .returning();

      return this.getWrittenTopic(newTopic.id);
    } catch (error) {
      this.handleServiceError(error, '创建话题');
    }
  }

  /**
   * Update topic
   * @param topicId Topic ID
   * @param title Topic title
   * @returns Updated topic info
   */
  async updateTopic(topicId: string, payload: TopicUpdateRequest): Promise<Partial<TopicResponse>> {
    try {
      // Permission check
      const permissionResult = await this.resolveOperationPermission('TOPIC_UPDATE', {
        targetTopicId: topicId,
      });

      if (!permissionResult.isPermitted) {
        throw this.createAuthorizationError(permissionResult.message || '没有权限更新该话题');
      }

      // Build query conditions to check if topic exists
      const whereConditions = [eq(topics.id, topicId)];

      // Apply permission conditions
      const permissionWhere = this.buildPermissionWhere(topics, permissionResult.condition);
      if (permissionWhere) whereConditions.push(permissionWhere);

      const { metadata, model, provider, ...fields } = payload;
      // Same co-editing gates as tRPC `updateTopicModel`: `use` access on the
      // conversation, and never a share visitor's topic.
      if (model && provider) {
        const guardCtx = { db: this.db, userId: this.userId, workspaceId: this.workspaceId };
        await assertCanUseTopicTargets(guardCtx, [topicId]);
        await assertCreatorTopicTargets(guardCtx, [topicId]);
      }
      const [updatedTopic] = await this.db
        .update(topics)
        .set({
          ...fields,
          // The server keeps the engine and the live turn of the topic next to what a caller sets.
          ...(metadata && {
            metadata: sql`(coalesce(${topics.metadata}, '{}'::jsonb) - ${sql.param(
              Object.keys(TopicUpdateMetadataSchema.shape),
            )}::text[]) || ${JSON.stringify(metadata)}::jsonb`,
          }),
          updatedAt: new Date(),
        })
        .where(and(...whereConditions))
        .returning();

      if (!updatedTopic) {
        throw this.createNotFoundError('话题不存在');
      }

      // The model pin carries a model-scoped effort pin in the metadata, so it
      // goes through the model's row-locked switch rather than a plain write.
      if (model && provider) {
        await new TopicModel(this.db, this.userId, this.workspaceId).updateModelPin(topicId, {
          model,
          provider,
        });
      }

      // A model pin already asserted `use` (which includes `view`); a plain
      // field update did not, so its read-back still checks.
      return model && provider
        ? this.getWrittenTopic(updatedTopic.id)
        : this.getTopicById(updatedTopic.id);
    } catch (error) {
      // The conversation guards throw `TRPCError`; the controller maps its code.
      if (error instanceof TRPCError) throw error;
      return this.handleServiceError(error, '更新话题');
    }
  }

  /**
   * Delete topic
   * @param topicId Topic ID
   */
  async deleteTopic(topicId: string): Promise<void> {
    try {
      // Permission check
      const permissionResult = await this.resolveOperationPermission('TOPIC_DELETE', {
        targetTopicId: topicId,
      });

      if (!permissionResult.isPermitted) {
        throw this.createAuthorizationError(permissionResult.message || '没有权限删除该话题');
      }

      // Build query conditions to check if topic exists
      const whereConditions = [eq(topics.id, topicId)];

      // Apply permission conditions
      const permissionWhere = this.buildPermissionWhere(topics, permissionResult.condition);
      if (permissionWhere) whereConditions.push(permissionWhere);

      const [existingTopic] = await this.db
        .select({ id: topics.id })
        .from(topics)
        .where(and(...whereConditions))
        .limit(1);

      if (!existingTopic) {
        throw this.createNotFoundError('话题不存在');
      }

      // Recycle bin, as the app's own delete: the topic and its messages are
      // stamped, not dropped, so the deletion shows up in `GET /trash` and can
      // be restored. A topic already in the bin stamps nothing.
      const trashed = await new TrashService(this.db, this.userId, this.workspaceId).trashTopics([
        topicId,
      ]);
      if (trashed.length === 0) {
        throw this.createNotFoundError('话题不存在');
      }

      this.log('info', 'Topic deleted successfully', { topicId });
    } catch (error) {
      return this.handleServiceError(error, '删除话题');
    }
  }
}
