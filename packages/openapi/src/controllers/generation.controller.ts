import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';

import { BaseController } from '../common/base.controller';
import { GenerationRestService } from '../services/generation.service';
import { TextGenerationRestService } from '../services/text-generation.service';
import type {
  CreateImageGenerationRequest,
  CreateVideoGenerationRequest,
  GenerationIdParam,
  GenerationListQuery,
} from '../types/generation.type';
import type { ObjectGenerationRequest, TextGenerationRequest } from '../types/text-generation.type';

const KEEPALIVE_MS = 15_000;

/**
 * Text, JSON, image and video generation controller.
 * Handles HTTP concerns only — generation rules live in the shared image / video procedures.
 */
export class GenerationController extends BaseController {
  /** How long a non-streaming text / object generation may run (see `generationSignal`). */
  static nonStreamingDeadlineMs = 110_000;

  /**
   * The signal a text / object generation runs under. It always follows the
   * client, so a caller that goes away stops the model call. A plain request
   * also gets a deadline: the CDN in front of the API drops a response that has
   * sent nothing after 120 seconds, so stopping a little earlier answers a JSON
   * 500 `upstream_timeout` that points at `stream: true` instead of the CDN's
   * HTML page. A streamed request keeps its connection alive and has no deadline.
   */
  private generationSignal(c: Context, stream: boolean | undefined): AbortSignal {
    return stream
      ? c.req.raw.signal
      : AbortSignal.any([
          c.req.raw.signal,
          AbortSignal.timeout(GenerationController.nonStreamingDeadlineMs),
        ]);
  }

  private async service(c: Context) {
    return new GenerationRestService(
      await this.getDatabase(),
      this.getUserId(c),
      this.getWorkspaceId(c),
    );
  }

  private async textService(c: Context) {
    return new TextGenerationRestService(
      await this.getDatabase(),
      this.getUserId(c),
      this.getWorkspaceId(c),
    );
  }

  /**
   * `stream: true`: the generation runs behind an open `text/event-stream` that
   * comments keep alive, then the response the plain request would have sent
   * becomes one event. Refusals settle before the stream opens, so they stay
   * HTTP errors instead of events on a response that already reads as 200.
   */
  private streamOneShot(c: Context, respond: () => Promise<Response>): Response {
    return streamSSE(c, async (stream) => {
      await stream.write(': open\n\n');
      const keepalive = setInterval(() => void stream.write(': keepalive\n\n'), KEEPALIVE_MS);
      try {
        const response = await respond();
        await stream.writeSSE({
          data: await response.text(),
          event: response.ok ? 'generation.completed' : 'error',
        });
      } finally {
        clearInterval(keepalive);
      }
    });
  }

  /** POST /api/v1/text/generations */
  async generateText(c: Context): Promise<Response> {
    try {
      const body = await this.getBody<TextGenerationRequest>(c);
      const service = await this.textService(c);
      const target = await service.resolveModel(body);
      const signal = this.generationSignal(c, body.stream);
      const respond = async () => {
        try {
          return this.success(
            c,
            await service.generateText(body, target, signal),
            'Text generated',
          );
        } catch (error) {
          return this.handleError(c, error);
        }
      };
      return body.stream ? this.streamOneShot(c, respond) : await respond();
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /** POST /api/v1/objects/generations */
  async generateObject(c: Context): Promise<Response> {
    try {
      const body = await this.getBody<ObjectGenerationRequest>(c);
      const service = await this.textService(c);
      const target = await service.resolveObjectTarget(body);
      const signal = this.generationSignal(c, body.stream);
      const respond = async () => {
        try {
          return this.success(
            c,
            await service.generateObject(body, target, signal),
            'Object generated',
          );
        } catch (error) {
          return this.handleError(c, error);
        }
      };
      return body.stream ? this.streamOneShot(c, respond) : await respond();
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /** POST /api/v1/images/generations */
  async createImages(c: Context): Promise<Response> {
    try {
      const body = await this.getBody<CreateImageGenerationRequest>(c);
      const service = await this.service(c);
      return this.success(c, await service.createImages(body), 'Image generation started');
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /** POST /api/v1/videos/generations */
  async createVideo(c: Context): Promise<Response> {
    try {
      const body = await this.getBody<CreateVideoGenerationRequest>(c);
      const service = await this.service(c);
      return this.success(c, await service.createVideo(body), 'Video generation started', 202);
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /** GET /api/v1/generations */
  async listGenerations(c: Context): Promise<Response> {
    try {
      const query = this.getQuery<GenerationListQuery>(c);
      const service = await this.service(c);
      return this.list(c, 'items', await service.listGenerations(query), {
        message: 'Generations retrieved successfully',
        pagination: query,
      });
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /** GET /api/v1/generations/:id */
  async getGeneration(c: Context): Promise<Response> {
    try {
      const { id } = this.getParams<GenerationIdParam>(c);
      const service = await this.service(c);
      return this.success(c, await service.getGeneration(id), 'Generation retrieved');
    } catch (error) {
      return this.handleError(c, error);
    }
  }

  /** DELETE /api/v1/generations/:id */
  async deleteGeneration(c: Context): Promise<Response> {
    try {
      const { id } = this.getParams<GenerationIdParam>(c);
      const service = await this.service(c);
      return this.success(c, await service.deleteGeneration(id), 'Generation deleted');
    } catch (error) {
      return this.handleError(c, error);
    }
  }
}
