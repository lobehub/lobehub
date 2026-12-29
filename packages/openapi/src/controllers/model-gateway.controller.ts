import { randomUUID } from 'node:crypto';

import { isRecord } from '@lobechat/utils/object';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

import { BaseController } from '../common/base.controller';
import {
  ApiException,
  errorInitFromException,
  getRequestId,
  renderApiError,
} from '../common/errors';
import {
  describeRelayFailure,
  encodeAnthropicStream,
  normalizeAnthropicRequest,
} from '../services/heterogeneous-direct.service';
import { anthropicToolChoiceOf, buildAnthropicMessage } from '../services/model-gateway.anthropic';
import {
  buildChatCompletion,
  encodeChatCompletionsStream,
  normalizeChatCompletionsRequest,
} from '../services/model-gateway.chat-completions';
import { collectGatewayResult } from '../services/model-gateway.result';
import type { GatewayModel } from '../services/model-gateway.service';
import { ModelGatewayService } from '../services/model-gateway.service';

const SSE_HEADERS = { 'Cache-Control': 'no-cache', 'Content-Type': 'text/event-stream' };
const EPOCH = '1970-01-01T00:00:00Z';

const releasedAtOf = (model: GatewayModel) => {
  const time = model.releasedAt ? Date.parse(model.releasedAt) : Number.NaN;
  return Number.isNaN(time) ? undefined : new Date(time);
};

const toOpenAIModel = (model: GatewayModel) => ({
  created: Math.floor((releasedAtOf(model)?.getTime() ?? 0) / 1000),
  id: model.id,
  object: 'model' as const,
  owned_by: model.provider,
});

const toAnthropicModel = (model: GatewayModel) => ({
  created_at: releasedAtOf(model)?.toISOString() ?? EPOCH,
  display_name: model.displayName,
  id: model.id,
  type: 'model' as const,
});

/** Anthropic's cursor page: `limit` (1–1000, default 20) after `after_id` or before `before_id`. */
export const anthropicModelPage = (
  models: GatewayModel[],
  query: { after_id?: string; before_id?: string; limit?: string },
) => {
  const requested = Number(query.limit ?? 20);
  const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 1000) : 20;
  const indexOf = (id: string) => models.findIndex((model) => model.id === id);
  let page: GatewayModel[];
  let hasMore: boolean;
  if (query.before_id) {
    const end = indexOf(query.before_id);
    const start = Math.max(0, end - limit);
    page = end < 0 ? [] : models.slice(start, end);
    hasMore = start > 0;
  } else {
    const start = query.after_id ? indexOf(query.after_id) + 1 : 0;
    page = query.after_id && start === 0 ? [] : models.slice(start, start + limit);
    hasMore = start + limit < models.length && page.length > 0;
  }
  return {
    data: page.map(toAnthropicModel),
    first_id: page[0]?.id ?? null,
    has_more: hasMore,
    last_id: page.at(-1)?.id ?? null,
  };
};

/**
 * OpenAI- and Anthropic-compatible model endpoints (`/openai/v1/*`,
 * `/anthropic/v1/*`). Bodies are the vendors' wire formats, so they are read
 * here rather than validated by a LobeHub schema; errors use the vendor shape
 * the route's error renderer sets.
 */
export class ModelGatewayController extends BaseController {
  private async service(c: Context) {
    return new ModelGatewayService(
      await this.getDatabase(),
      this.getUserId(c),
      this.getWorkspaceId(c),
    );
  }

  /** Refusals keep their status; a runtime failure keeps the provider's reason and the retry hint SDKs read. */
  private fail(c: Context, error: unknown): Response {
    if (error instanceof HTTPException) return renderApiError(c, errorInitFromException(error));
    console.error(`Model gateway error [${getRequestId(c)}]:`, error);
    const { message, retryable, status } = describeRelayFailure(error);
    const response = renderApiError(c, { message, status });
    response.headers.set('x-should-retry', String(retryable));
    return response;
  }

  private async readRequest(c: Context) {
    const body = await c.req.json().catch(() => null);
    if (!isRecord(body))
      throw new ApiException(400, 'validation_error', 'Invalid JSON request body');
    if (typeof body.model !== 'string' || !body.model.trim()) {
      throw new ApiException(400, 'validation_error', 'Invalid request: model is required', [
        { message: 'Required', path: 'json.model' },
      ]);
    }
    return body as Record<string, unknown> & { model: string };
  }

  private async findModel(c: Context) {
    const id = c.req.param('id') ?? '';
    const model = await (await this.service(c)).findModel(id);
    if (!model) throw new ApiException(404, 'not_found', `The model '${id}' does not exist`);
    return model;
  }

  /** GET /openai/v1/models */
  async listOpenAIModels(c: Context): Promise<Response> {
    try {
      const models = await (await this.service(c)).listChatModels();
      return c.json({ data: models.map(toOpenAIModel), object: 'list' });
    } catch (error) {
      return this.fail(c, error);
    }
  }

  /** GET /openai/v1/models/{id} */
  async getOpenAIModel(c: Context): Promise<Response> {
    try {
      return c.json(toOpenAIModel(await this.findModel(c)));
    } catch (error) {
      return this.fail(c, error);
    }
  }

  /** GET /anthropic/v1/models */
  async listAnthropicModels(c: Context): Promise<Response> {
    try {
      const models = await (await this.service(c)).listChatModels();
      return c.json(anthropicModelPage(models, c.req.query()));
    } catch (error) {
      return this.fail(c, error);
    }
  }

  /** GET /anthropic/v1/models/{id} */
  async getAnthropicModel(c: Context): Promise<Response> {
    try {
      return c.json(toAnthropicModel(await this.findModel(c)));
    } catch (error) {
      return this.fail(c, error);
    }
  }

  /** POST /openai/v1/chat/completions */
  async chatCompletions(c: Context): Promise<Response> {
    try {
      const body = await this.readRequest(c);
      const payload = normalizeChatCompletionsRequest(body);
      const service = await this.service(c);
      const target = await service.resolveModel(body.model);
      const source = await service.invoke(target, payload, c.req.raw.signal);
      const meta = {
        created: Math.floor(Date.now() / 1000),
        id: `chatcmpl-${randomUUID().replaceAll('-', '')}`,
        model: target.id,
      };

      if (body.stream === true) {
        const options = isRecord(body.stream_options) ? body.stream_options : {};
        return new Response(
          encodeChatCompletionsStream(source, {
            ...meta,
            includeUsage: options.include_usage === true,
          }),
          { headers: SSE_HEADERS },
        );
      }
      const result = await collectGatewayResult(source);
      if (result.error !== undefined) return this.fail(c, result.error);
      return c.json(buildChatCompletion(result, meta));
    } catch (error) {
      return this.fail(c, error);
    }
  }

  /** POST /anthropic/v1/messages, called with a LobeHub API key or OAuth token. */
  async anthropicMessages(c: Context): Promise<Response> {
    try {
      const body = await this.readRequest(c);
      const service = await this.service(c);
      const target = await service.resolveModel(body.model);
      const toolChoice = anthropicToolChoiceOf(body.tool_choice);
      const { model: _model, ...payload } = normalizeAnthropicRequest(body, target.model);
      const source = await service.invoke(
        target,
        { ...payload, ...(toolChoice ? { tool_choice: toolChoice } : {}) },
        c.req.raw.signal,
      );

      if (body.stream === true) {
        return new Response(encodeAnthropicStream(source, target.id), { headers: SSE_HEADERS });
      }
      const result = await collectGatewayResult(source);
      if (result.error !== undefined) return this.fail(c, result.error);
      return c.json(
        buildAnthropicMessage(result, {
          id: `msg_${randomUUID().replaceAll('-', '')}`,
          model: target.id,
        }),
      );
    } catch (error) {
      return this.fail(c, error);
    }
  }
}
