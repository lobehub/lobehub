import { REQUEST_AGENT_ID_HEADER, REQUEST_OPERATION_ID_HEADER } from '@lobechat/const';
import type { Context } from 'hono';

import { resolveAgentCreator } from '@/server/services/agent/creator';

import { BaseController } from '../common/base.controller';
import { AgentService } from '../services/agent.service';
import type {
  AgentDeleteRequest,
  CreateAgentRequest,
  GetAgentsRequest,
  UpdateAgentRequest,
} from '../types/agent.type';
import type { DeletedResource } from '../types/common.type';

/**
 * Agent controller class
 * Handles Agent-related HTTP requests and responses
 */
export class AgentController extends BaseController {
  /** The agent whose run makes this request, when it names one the caller may speak for. */
  private async getAgentCreator(c: Context) {
    return resolveAgentCreator(
      {
        db: await this.getDatabase(),
        userId: this.getUserId(c)!,
        workspaceId: this.getWorkspaceId(c),
      },
      {
        agentId: c.req.header(REQUEST_AGENT_ID_HEADER),
        operationId: c.req.header(REQUEST_OPERATION_ID_HEADER),
      },
    );
  }

  async duplicateAgent(c: Context) {
    try {
      const { id } = this.getParams<{ id: string }>(c);
      const body = await this.getBody<{ title?: string }>(c);
      const service = new AgentService(
        await this.getDatabase(),
        this.getUserId(c)!,
        this.getWorkspaceId(c),
      );
      const creator = await this.getAgentCreator(c);
      return this.success(
        c,
        await service.duplicateAgent(id, body.title, creator),
        'Agent duplicated',
        201,
      );
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /**
   * Retrieves a list of all Agents in the system
   * GET /api/v1/agents/list
   * @param c Hono Context
   * @returns Agent list response
   */
  async queryAgents(c: Context): Promise<Response> {
    try {
      const request = await this.getQuery<GetAgentsRequest>(c);

      const db = await this.getDatabase();
      const agentService = new AgentService(db, this.getUserId(c), this.getWorkspaceId(c));
      const agentsList = await agentService.queryAgents(request);

      return this.list(c, 'agents', agentsList, {
        message: 'Agent list retrieved successfully',
        pagination: request,
      });
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /**
   * Creates an agent
   * POST /api/v1/agents/create
   * @param c Hono Context
   * @returns Created Agent information response
   */
  async createAgent(c: Context): Promise<Response> {
    try {
      const body = await this.getBody<CreateAgentRequest>(c);

      const db = await this.getDatabase();
      const agentService = new AgentService(db, this.getUserId(c), this.getWorkspaceId(c));
      const createdAgent = await agentService.createAgent(body, await this.getAgentCreator(c));

      return this.success(c, createdAgent, 'Agent created successfully');
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /**
   * Updates an agent
   * PUT /api/v1/agents/:id
   * @param c Hono Context
   * @returns Updated Agent information response
   */
  async updateAgent(c: Context): Promise<Response> {
    try {
      const { id } = this.getParams<{ id: string }>(c);
      const body = await this.getBody<UpdateAgentRequest>(c);

      const updateRequest: UpdateAgentRequest = {
        ...body,
        id,
      };

      const db = await this.getDatabase();
      const agentService = new AgentService(db, this.getUserId(c), this.getWorkspaceId(c));
      const updatedAgent = await agentService.updateAgent(updateRequest);

      return this.success(c, updatedAgent, 'Agent updated successfully');
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /**
   * Deletes an agent
   * DELETE /api/v1/agents/delete
   * @param c Hono Context
   * @returns Deletion result response
   */
  async deleteAgent(c: Context): Promise<Response> {
    try {
      const { id } = this.getParams<{ id: string }>(c);
      const request: AgentDeleteRequest = { agentId: id };

      const db = await this.getDatabase();
      const agentService = new AgentService(db, this.getUserId(c), this.getWorkspaceId(c));
      await agentService.deleteAgent(request);

      return this.success(
        c,
        { deleted: true, id } satisfies DeletedResource,
        'Agent deleted successfully',
      );
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /**
   * Retrieves Agent details by ID
   * GET /api/v1/agents/:id
   * @param c Hono Context
   * @returns Agent detail response
   */
  async getAgentById(c: Context): Promise<Response> {
    try {
      const { id: agentId } = this.getParams<{ id: string }>(c);
      const db = await this.getDatabase();
      const agentService = new AgentService(db, this.getUserId(c), this.getWorkspaceId(c));
      const agent = await agentService.getAgentById(agentId);

      if (!agent) {
        return this.error(c, 'Agent not found', 404);
      }

      return this.success(c, agent, 'Agent details retrieved successfully');
    } catch (error) {
      return this.handleError(c, error);
    }
  }
}
