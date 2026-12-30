import { and, count, desc, eq, ilike, inArray, isNull, not, or, sql } from 'drizzle-orm';

import { type AgentCreator, AgentModel } from '@/database/models/agent';
import { ResourceTransferRequestModel } from '@/database/models/resourceTransferRequest';
import type { FileItem, KnowledgeBaseItem, NewAgent } from '@/database/schemas';
import { agents, agentsToSessions } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { getNewAgentPlugins } from '@/database/utils/agentConfig';
import { keepStoredHarness } from '@/database/utils/agentEngine';
import { idGenerator, randomSlug } from '@/database/utils/idGenerator';
import { ensureAgentPluginMarketSkills } from '@/server/services/skill/ensure';
import { TrashService } from '@/server/services/trash';
import { isWorkspacePrimaryOwner } from '@/server/services/workspacePermission';

import { BaseService } from '../common/base.service';
import { resolveClearedAgencyConfig } from '../helpers/agent-policy-keys';
import { mergeJsonPatch } from '../helpers/json-patch';
import { processPaginationConditions } from '../helpers/pagination';
import {
  projectPublicAgent,
  projectPublicFile,
  projectPublicKnowledgeBase,
} from '../helpers/public-fields';
import type { ServiceResult } from '../types';
import type {
  AgentDeleteRequest,
  AgentDetailResponse,
  AgentListResponse,
  CreateAgentRequest,
  GetAgentsRequest,
  UpdateAgentRequest,
} from '../types/agent.type';

/**
 * Agent service implementation class
 */
export class AgentService extends BaseService {
  constructor(db: LobeChatDatabase, userId: string | null, workspaceId?: string) {
    super(db, userId, workspaceId);
  }

  async duplicateAgent(id: string, title?: string, creator?: AgentCreator) {
    const permission = await this.resolveOperationPermission('AGENT_FORK', { targetAgentId: id });
    if (!permission.isPermitted)
      throw this.createAuthorizationError('No permission to duplicate agent');
    const result = await new AgentModel(this.db, this.userId, this.workspaceId).duplicate(
      id,
      title,
      undefined,
      creator,
    );
    if (!result) throw this.createNotFoundError('Agent not found');

    // AgentModel.duplicate copies an explicit field list without metadata, and the
    // rest of metadata is private, so only the public personal flag is carried over.
    const source = await this.db.query.agents.findFirst({ where: eq(agents.id, id) });
    if (source?.metadata?.personal === true) {
      const copy = await this.db.query.agents.findFirst({ where: eq(agents.id, result.agentId) });
      await this.db
        .update(agents)
        .set({ metadata: { ...copy?.metadata, personal: true } })
        .where(eq(agents.id, result.agentId));
    }

    // The copy was just written in the caller's scope, so it is readable; a
    // miss here would mean the copy vanished, which is still "not found".
    const duplicated = await this.getAgentById(result.agentId);
    if (!duplicated) throw this.createNotFoundError('Duplicated agent not found');
    return duplicated;
  }

  /**
   * Get the user's Agent list
   * @param page Page number, starting from 1
   * @param pageSize Items per page, maximum 100
   * @returns The user's Agent list
   */
  async queryAgents(request: GetAgentsRequest): ServiceResult<AgentListResponse> {
    this.log('info', 'get agent list', { request });

    const { keyword, personal } = request;

    try {
      // Base filter: current user + exclude virtual agents (inbox, supervisor, etc.)
      const baseConditions = and(
        this.buildWorkspaceWhere(agents),
        or(eq(agents.virtual, false), isNull(agents.virtual)),
      );

      const personalCondition = sql`coalesce(${agents.metadata} -> 'personal' = 'true'::jsonb, false)`;
      const whereConditions = and(
        baseConditions,
        // `name` is the label the product shows, `title` the fallback: match both.
        keyword
          ? or(ilike(agents.name, `%${keyword}%`), ilike(agents.title, `%${keyword}%`))
          : undefined,
        personal === undefined ? undefined : personal ? personalCondition : not(personalCondition),
      );

      const query = this.db.query.agents.findMany({
        ...processPaginationConditions(request),
        orderBy: desc(agents.createdAt),
        where: whereConditions,
      });

      const countQuery = this.db.select({ count: count() }).from(agents).where(whereConditions);

      const [agentsList, totalResult] = await Promise.all([query, countQuery]);

      this.log('info', `found ${agentsList.length} agents`);

      return {
        agents: agentsList.map(projectPublicAgent),
        total: totalResult[0]?.count ?? 0,
      };
    } catch (error) {
      this.handleServiceError(error, 'get agent list');
    }
  }

  /**
   * Create an agent
   * @param request Create request parameters
   * @param creator The agent whose run creates it; omitted when a person does
   * @returns Created Agent info
   */
  async createAgent(
    request: CreateAgentRequest,
    creator?: AgentCreator,
  ): ServiceResult<AgentDetailResponse> {
    this.log('info', 'create agent', { title: request.title });

    try {
      const created = await this.db.transaction(async (tx) => {
        // Prepare creation data
        const newAgentData: NewAgent = {
          accessedAt: new Date(),
          agencyConfig: request.agencyConfig || null,
          avatar: request.avatar || null,
          chatConfig: request.chatConfig || null,
          createdAt: new Date(),
          createdByAgentId: creator?.agentId ?? null,
          createdByOperationId: creator?.operationId ?? null,
          description: request.description || null,
          id: idGenerator('agents'),
          metadata: request.personal ? { personal: true } : null,
          model: request.model || null,
          params: request.params ?? {},
          plugins: getNewAgentPlugins(request),
          provider: request.provider || null,
          slug: randomSlug(4), // Auto-generated slug
          systemRole: request.systemRole || null,
          title: request.title,
          updatedAt: new Date(),
          ...this.buildWorkspacePayload({}),
        };

        // Insert into database
        const [createdAgent] = await tx.insert(agents).values(newAgentData).returning();
        this.log('info', 'agent created successfully', {
          id: createdAgent.id,
          slug: createdAgent.slug,
        });

        return projectPublicAgent(createdAgent);
      });

      if (this.userId && request.plugins?.length) {
        await ensureAgentPluginMarketSkills({
          db: this.db,
          plugins: request.plugins,
          userId: this.userId,
          workspaceId: this.workspaceId,
        });
      }

      return created;
    } catch (error) {
      this.handleServiceError(error, 'create agent');
    }
  }

  /**
   * Update an agent
   * @param request Update request parameters
   * @returns Updated Agent info
   */
  async updateAgent(request: UpdateAgentRequest): ServiceResult<AgentDetailResponse> {
    this.log('info', 'update agent', { id: request.id, title: request.title });

    try {
      // Permission validation
      const permissionResult = await this.resolveOperationPermission('AGENT_UPDATE', {
        targetAgentId: request.id,
      });

      if (!permissionResult.isPermitted) {
        throw this.createAuthorizationError(
          permissionResult.message || 'No permission to update this agent',
        );
      }

      return await this.db.transaction(async (tx) => {
        // Build query conditions
        const whereConditions = [eq(agents.id, request.id)];
        const permissionWhere = this.buildPermissionWhere(agents, permissionResult.condition);
        if (permissionWhere) whereConditions.push(permissionWhere);

        // Check if the Agent exists
        const existingAgent = await tx.query.agents.findFirst({
          where: and(...whereConditions),
        });

        if (!existingAgent) {
          throw this.createBusinessError(`Agent ID "${request.id}" not found`);
        }

        // Only update fields actually provided in the request to avoid overwriting existing values with undefined
        const updateData: Record<string, unknown> = { updatedAt: new Date() };

        if (request.agencyConfig !== undefined) {
          // Merged, not replaced. The request schema exposes only the graph
          // slice of `agencyConfig`, while the column also carries the member
          // permission policies, device bindings and execution settings
          // written elsewhere — so replacing the object would silently delete
          // every one of them, including the topic-share policy that keeps a
          // restricted agent's conversations from being published.
          //
          // An explicit `null` still clears the column, as it always did. What
          // survives that clear depends on authority: this endpoint authorizes
          // on `AGENT_UPDATE`, which workspace Admins hold for *everyone's*
          // agents, while the policy keys are the agent creator's and the
          // workspace primary owner's alone — the same gate `updateAgentConfig`
          // applies. Without this an Admin could reset a `restricted` policy by
          // clearing a column whose policy keys the schema cannot even express.
          const canWritePolicies =
            existingAgent.userId === this.userId ||
            (!!existingAgent.workspaceId &&
              (await isWorkspacePrimaryOwner({
                db: tx,
                userId: this.userId,
                workspaceId: existingAgent.workspaceId,
              })));

          updateData.agencyConfig =
            request.agencyConfig === null
              ? resolveClearedAgencyConfig(existingAgent.agencyConfig, canWritePolicies)
              : mergeJsonPatch(existingAgent.agencyConfig, request.agencyConfig);
        }
        if (request.avatar !== undefined) updateData.avatar = request.avatar ?? null;
        if (request.chatConfig !== undefined) {
          // Same reason as `agencyConfig` above: the schema exposes 13 of
          // `LobeAgentChatConfig`'s fields, so replacing the object would drop
          // the two dozen a caller has no way to send back.
          updateData.chatConfig = keepStoredHarness(
            request.chatConfig === null
              ? null
              : mergeJsonPatch(existingAgent.chatConfig, request.chatConfig),
          );
        }
        if (request.description !== undefined) updateData.description = request.description ?? null;
        if (request.plugins !== undefined) updateData.plugins = request.plugins;
        if (request.model !== undefined) updateData.model = request.model ?? null;
        if (request.provider !== undefined) updateData.provider = request.provider ?? null;
        if (request.systemRole !== undefined) updateData.systemRole = request.systemRole ?? null;
        if (request.title !== undefined) updateData.title = request.title;

        if (request.personal !== undefined) {
          updateData.metadata = { ...existingAgent.metadata, personal: request.personal };
        }

        // Merge params instead of fully overwriting
        if (request.params !== undefined) {
          updateData.params = mergeJsonPatch(existingAgent.params, request.params);
        }

        // Update database
        const [updatedAgent] = await tx
          .update(agents)
          .set(updateData)
          .where(and(...whereConditions))
          .returning();

        this.log('info', 'agent updated successfully', {
          id: updatedAgent.id,
          slug: updatedAgent.slug,
        });
        return projectPublicAgent(updatedAgent);
      });
    } catch (error) {
      this.handleServiceError(error, 'update agent');
    }
  }

  /**
   * Delete an agent
   * @param request Delete request parameters
   */
  async deleteAgent(request: AgentDeleteRequest): ServiceResult<void> {
    this.log('info', 'delete agent', {
      agentId: request.agentId,
      migrateSessionTo: request.migrateSessionTo,
    });

    try {
      // Permission validation
      const permissionResult = await this.resolveOperationPermission('AGENT_DELETE', {
        targetAgentId: request.agentId,
      });

      if (!permissionResult.isPermitted) {
        throw this.createAuthorizationError(
          permissionResult.message || 'No permission to delete this agent',
        );
      }

      // Check if the Agent to be deleted exists
      const targetAgent = await this.db.query.agents.findFirst({
        where: and(eq(agents.id, request.agentId), this.buildWorkspaceWhere(agents)),
      });

      if (!targetAgent) {
        throw this.createNotFoundError(`Agent ID ${request.agentId} not found`);
      }

      if (request.migrateSessionTo) {
        // Validate that the migration target Agent exists and belongs to the current user
        const migrateTarget = await this.db.query.agents.findFirst({
          where: and(eq(agents.id, request.migrateSessionTo), this.buildWorkspaceWhere(agents)),
        });

        if (!migrateTarget) {
          throw this.createBusinessError(
            `Migration target agent ID ${request.migrateSessionTo} not found`,
          );
        }

        // Migrate session associations to the target Agent
        await this.migrateAgentSessions(request.agentId, request.migrateSessionTo);

        this.log('info', 'session migration completed', {
          from: request.agentId,
          to: request.migrateSessionTo,
        });
      }

      // Recycle bin, as the app's own delete: the agent, its session shells and
      // every topic still under it are stamped, not dropped, so the deletion
      // shows up in `GET /trash` and can be restored. The FK cascade only runs
      // when the bin is purged.
      const trashed = await new TrashService(this.db, this.userId, this.workspaceId).trashAgent(
        request.agentId,
      );
      if (!trashed) throw this.createNotFoundError(`Agent ID ${request.agentId} not found`);

      // A pending handover would move ownership of trashed content; void it,
      // as the app does.
      if (this.workspaceId) {
        await new ResourceTransferRequestModel(this.db, this.workspaceId).invalidateForResources(
          'agent',
          [request.agentId],
        );
      }

      this.log('info', 'agent deleted successfully', { agentId: request.agentId });
    } catch (error) {
      this.handleServiceError(error, 'delete agent');
    }
  }

  /**
   * Get Agent details by ID
   * @param agentId Agent ID
   * @returns Agent details
   */
  async getAgentById(agentId: string): ServiceResult<AgentDetailResponse | null> {
    this.log('info', 'get agent details by ID', { agentId });

    try {
      // Permission validation
      const permissionResult = await this.resolveOperationPermission('AGENT_READ', {
        targetAgentId: agentId,
      });

      if (!permissionResult.isPermitted) {
        throw this.createAuthorizationError(
          permissionResult.message || 'No permission to access this agent',
        );
      }

      if (!this.userId) {
        throw this.createAuthError('Not logged in, cannot get agent details');
      }

      // Reuse AgentModel methods to get the full Agent configuration
      const agentModel = new AgentModel(this.db, this.userId, this.workspaceId);
      const agent = await agentModel.getAgentConfigById(agentId);

      if (!agent || !agent.id) {
        this.log('warn', 'agent not found', { agentId });
        return null;
      }

      return {
        ...projectPublicAgent(agent),
        files: agent.files
          .filter((file) => file.id)
          .map((file) => ({
            ...projectPublicFile(file as FileItem),
            enabled: file.enabled,
          })),
        knowledgeBases: agent.knowledgeBases
          .filter((knowledgeBase) => knowledgeBase.id)
          .map((knowledgeBase) => ({
            ...projectPublicKnowledgeBase(knowledgeBase as KnowledgeBaseItem),
            enabled: knowledgeBase.enabled,
          })),
      };
    } catch (error) {
      this.handleServiceError(error, 'get agent details');
    }
  }

  /**
   * Migrate an Agent's sessions to another Agent
   * @param fromAgentId Source Agent ID
   * @param toAgentId Target Agent ID
   * @private
   */
  private async migrateAgentSessions(fromAgentId: string, toAgentId: string): Promise<void> {
    this.log('info', 'start migrating sessions', { fromAgentId, toAgentId });

    try {
      await this.db.transaction(async (tx) => {
        // Get all sessionIds associated with the source Agent
        const links = await tx
          .select({ sessionId: agentsToSessions.sessionId })
          .from(agentsToSessions)
          .where(
            and(
              eq(agentsToSessions.agentId, fromAgentId),
              this.buildWorkspaceWhere(agentsToSessions),
            ),
          );

        if (links.length === 0) return;

        const sessionIds = links.map((l) => l.sessionId);

        // Delete source agent's association records, then insert new records pointing to the target agent
        // Directly updating agentId may violate the unique constraint, so use delete + insert instead
        await tx
          .delete(agentsToSessions)
          .where(
            and(
              eq(agentsToSessions.agentId, fromAgentId),
              this.buildWorkspaceWhere(agentsToSessions),
            ),
          );

        // Check if the target agent is already associated with these sessions to avoid duplicate inserts
        const existingLinks = await tx
          .select({ sessionId: agentsToSessions.sessionId })
          .from(agentsToSessions)
          .where(
            and(
              eq(agentsToSessions.agentId, toAgentId),
              inArray(agentsToSessions.sessionId, sessionIds),
            ),
          );

        const existingSessionIds = new Set(existingLinks.map((l) => l.sessionId));
        const newSessionIds = sessionIds.filter((id) => !existingSessionIds.has(id));

        if (newSessionIds.length > 0) {
          await tx.insert(agentsToSessions).values(
            newSessionIds.map((sessionId) => ({
              agentId: toAgentId,
              sessionId,
              ...this.buildWorkspacePayload({}),
            })),
          );
        }

        this.log('info', 'session migration completed', { count: newSessionIds.length });
      });

      this.log('info', 'session migration succeeded', { fromAgentId, toAgentId });
    } catch (error) {
      this.handleServiceError(error, 'session migration');
    }
  }
}
