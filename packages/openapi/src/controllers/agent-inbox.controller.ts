import { resolveAgentInboxAgentId } from '@lobechat/const/apiKeyScope';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

import { AgentInboxError, AgentInboxService } from '@/server/services/agentInbox';

import { BaseController } from '../common/base.controller';
import type {
  AgentInboxDeclineRequest,
  AgentInboxReplyRequest,
  AgentInboxWebhookRequest,
} from '../types/agent-inbox.type';

export class AgentInboxController extends BaseController {
  /** The inbox the request's key speaks for; any other credential is refused. */
  private async service(c: Context) {
    const agentId =
      c.get('authType') === 'apikey'
        ? resolveAgentInboxAgentId(c.get('apiKeyScopes') as string[] | null | undefined)
        : undefined;
    if (!agentId) {
      throw new HTTPException(403, { message: 'This endpoint takes an agent inbox key' });
    }

    return new AgentInboxService(
      await this.getDatabase(),
      this.getUserId(c)!,
      (c.get('apiKeyWorkspaceId') as string | null | undefined) ?? undefined,
      agentId,
    );
  }

  private fail(c: Context, error: unknown) {
    if (error instanceof AgentInboxError) return this.error(c, error.message, error.status);
    return this.handleError(c, error);
  }

  async listRuns(c: Context) {
    try {
      const runs = await (await this.service(c)).listRuns();
      return this.success(c, { runs });
    } catch (error) {
      return this.fail(c, error);
    }
  }

  async reply(c: Context) {
    try {
      const { id } = this.getParams<{ id: string }>(c);
      const body = await this.getBody<AgentInboxReplyRequest>(c);
      const result = await (await this.service(c)).reply(id, body);
      return this.success(c, result, 'Reply posted');
    } catch (error) {
      return this.fail(c, error);
    }
  }

  async typing(c: Context) {
    try {
      const { id } = this.getParams<{ id: string }>(c);
      const result = await (await this.service(c)).typing(id);
      return this.success(c, result);
    } catch (error) {
      return this.fail(c, error);
    }
  }

  async decline(c: Context) {
    try {
      const { id } = this.getParams<{ id: string }>(c);
      const body = await this.getBody<AgentInboxDeclineRequest>(c);
      await (await this.service(c)).decline(id, body ?? {});
      return this.success(c, {}, 'Run declined');
    } catch (error) {
      return this.fail(c, error);
    }
  }

  async getWebhook(c: Context) {
    try {
      const webhook = await (await this.service(c)).getWebhook();
      return this.success(c, { webhook });
    } catch (error) {
      return this.fail(c, error);
    }
  }

  async setWebhook(c: Context) {
    try {
      const body = await this.getBody<AgentInboxWebhookRequest>(c);
      const webhook = await (await this.service(c)).setWebhook(body);
      return this.success(c, { webhook }, 'Webhook registered');
    } catch (error) {
      return this.fail(c, error);
    }
  }

  async removeWebhook(c: Context) {
    try {
      await (await this.service(c)).removeWebhook();
      return this.success(c, { webhook: null }, 'Webhook removed');
    } catch (error) {
      return this.fail(c, error);
    }
  }
}
