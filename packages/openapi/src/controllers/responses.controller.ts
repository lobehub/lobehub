import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';

import { BaseController } from '../common/base.controller';
import { ResponsesService } from '../services/responses.service';
import type { CreateResponseRequest } from '../types/responses.type';

/**
 * Responses Controller
 * Handles OpenResponses API requests
 */
export class ResponsesController extends BaseController {
  /**
   * POST /api/v1/responses
   * Create a model response (streaming or non-streaming)
   */
  async createResponse(c: Context): Promise<Response> {
    try {
      const body = await this.getBody<CreateResponseRequest>(c);
      const userId = this.getUserId(c);
      const db = await this.getDatabase();
      const service = new ResponsesService(db, userId, this.getWorkspaceId(c), {
        apiKeyId: this.getApiKeyId(c),
        oauthClientId: this.getOAuthClientId(c),
      });

      if (body.stream) {
        // `streamSSE` answers 200 the moment it opens, so authorization must
        // settle here; inside the generator a refusal could only surface as an
        // SSE event on a response that already read as accepted.
        await service.assertRunAuthorized(body, { beforeStream: true });
        return this.handleStreamingResponse(c, service, body);
      }

      const response = await service.createResponse(body);
      return c.json(response);
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  private handleStreamingResponse(
    c: Context,
    service: ResponsesService,
    params: CreateResponseRequest,
  ): Response {
    return streamSSE(c, async (stream) => {
      const generator = service.createStreamingResponse(params);

      for await (const event of generator) {
        await stream.writeSSE({
          data: JSON.stringify(event),
          event: event.type,
        });
      }
    });
  }
}
