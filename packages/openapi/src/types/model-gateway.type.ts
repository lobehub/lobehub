import { z } from 'zod';

import { ApiErrorCodeSchema } from '../common/errors';

/**
 * Response bodies of the OpenAI- and Anthropic-compatible routes. The vendors
 * own these formats; the schemas document the subset LobeHub answers with.
 */

const ModelIdSchema = z
  .string()
  .describe('`<provider>/<model>`, e.g. `lobehub/deepseek-flash`. Send it back as `model`.');

export const OpenAIModelSchema = z
  .object({
    created: z.number().int().describe('Release date as a Unix timestamp; 0 when unknown'),
    id: ModelIdSchema,
    object: z.literal('model'),
    owned_by: z.string().describe('The LobeHub provider id'),
  })
  .strict();

export const OpenAIModelListSchema = z
  .object({ data: z.array(OpenAIModelSchema), object: z.literal('list') })
  .strict();

export const AnthropicModelSchema = z
  .object({
    created_at: z.string().describe('Release date (ISO 8601); the Unix epoch when unknown'),
    display_name: z.string(),
    id: ModelIdSchema,
    type: z.literal('model'),
  })
  .strict();

export const AnthropicModelListSchema = z
  .object({
    data: z.array(AnthropicModelSchema),
    first_id: z.string().nullable(),
    has_more: z.boolean(),
    last_id: z.string().nullable(),
  })
  .strict();

const OpenAIUsageSchema = z
  .object({
    completion_tokens: z.number().int(),
    completion_tokens_details: z.object({ reasoning_tokens: z.number().int() }).optional(),
    prompt_tokens: z.number().int(),
    prompt_tokens_details: z.object({ cached_tokens: z.number().int() }),
    total_tokens: z.number().int(),
  })
  .strict();

export const ChatCompletionSchema = z
  .object({
    choices: z.array(
      z
        .object({
          finish_reason: z.enum(['length', 'stop', 'tool_calls']),
          index: z.number().int(),
          logprobs: z.null(),
          message: z
            .object({
              content: z.string().nullable(),
              reasoning_content: z.string().optional(),
              refusal: z.null(),
              role: z.literal('assistant'),
              tool_calls: z
                .array(
                  z
                    .object({
                      function: z.object({ arguments: z.string(), name: z.string() }).strict(),
                      id: z.string(),
                      type: z.literal('function'),
                    })
                    .strict(),
                )
                .optional(),
            })
            .strict(),
        })
        .strict(),
    ),
    created: z.number().int(),
    id: z.string(),
    model: ModelIdSchema,
    object: z.literal('chat.completion'),
    usage: OpenAIUsageSchema,
  })
  .strict();

/** One `data:` event of a streamed completion; the stream ends with `data: [DONE]`. */
export const ChatCompletionChunkSchema = z.looseObject({
  choices: z.array(z.looseObject({ delta: z.looseObject({}), index: z.number().int() })),
  created: z.number().int(),
  id: z.string(),
  model: ModelIdSchema,
  object: z.literal('chat.completion.chunk'),
  usage: OpenAIUsageSchema.optional(),
});

export const AnthropicMessageSchema = z
  .object({
    content: z.array(
      z.discriminatedUnion('type', [
        z.object({ signature: z.string(), thinking: z.string(), type: z.literal('thinking') }),
        z.object({ text: z.string(), type: z.literal('text') }),
        z.object({
          id: z.string(),
          input: z.unknown(),
          name: z.string(),
          type: z.literal('tool_use'),
        }),
      ]),
    ),
    id: z.string(),
    model: ModelIdSchema,
    role: z.literal('assistant'),
    stop_reason: z.enum(['end_turn', 'max_tokens', 'tool_use']),
    stop_sequence: z.null(),
    type: z.literal('message'),
    usage: z
      .object({
        cache_creation_input_tokens: z.number().int().optional(),
        cache_read_input_tokens: z.number().int().optional(),
        input_tokens: z.number().int(),
        output_tokens: z.number().int(),
      })
      .strict(),
  })
  .strict();

/** One Messages API stream event (`message_start`, `content_block_delta`, …). */
export const AnthropicStreamEventSchema = z.looseObject({ type: z.string() });

export const OpenAICompatErrorSchema = z
  .object({
    error: z
      .object({
        code: ApiErrorCodeSchema,
        message: z.string(),
        param: z.null(),
        type: z
          .string()
          .describe('`invalid_request_error`, `authentication_error`, `not_found_error`, …'),
      })
      .strict(),
    requestId: z.string(),
  })
  .strict();

export const AnthropicCompatErrorSchema = z
  .object({
    error: z
      .object({
        message: z.string(),
        type: z
          .string()
          .describe('`invalid_request_error`, `authentication_error`, `billing_error`, …'),
      })
      .strict(),
    request_id: z.string(),
    type: z.literal('error'),
  })
  .strict();
