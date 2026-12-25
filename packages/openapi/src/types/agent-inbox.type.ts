import { z } from 'zod';

export const AgentInboxRunSchema = z
  .object({
    id: z.string().describe('The run id. Post its reply to `/agent/inbox/runs/{id}/reply`.'),
    prompt: z
      .string()
      .describe(
        'Everything needed to answer, as one text: the Channel instructions, recent messages and the request.',
      ),
    queuedAt: z.string().describe('When the run was queued (ISO 8601).'),
    state: z
      .enum(['pending', 'taken'])
      .describe('`pending` until first read; `taken` after. The run stays open until its reply.'),
  })
  .strict()
  .meta({ id: 'AgentInboxRun' });

export const AgentInboxListSchema = z
  .object({ runs: z.array(AgentInboxRunSchema) })
  .strict()
  .meta({ id: 'AgentInboxList' });

export const AgentInboxRunIdParamSchema = z.object({
  id: z.string().min(1, 'Run id cannot be empty'),
});

export const AgentInboxReplyRequestSchema = z
  .object({
    content: z
      .string()
      .max(100_000)
      .optional()
      .describe('The reply, in Markdown. It is posted as the agent.'),
    error: z
      .object({ message: z.string().min(1).max(2000), type: z.string().max(100).optional() })
      .strict()
      .optional()
      .describe('Fail the run with this reason instead of answering.'),
  })
  .strict()
  .refine((body) => !!body.content?.trim() || !!body.error, {
    message: 'Send `content` or `error`',
  });

export const AgentInboxReplyResultSchema = z
  .object({ messageId: z.string().optional() })
  .strict()
  .meta({ id: 'AgentInboxReplyResult' });

export const AgentInboxTypingResultSchema = z
  .object({
    expiresAt: z
      .string()
      .describe(
        'Until when the run shows the agent at work (ISO 8601). Call again before then while still working.',
      ),
  })
  .strict()
  .meta({ id: 'AgentInboxTypingResult' });

export const AgentInboxDeclineRequestSchema = z
  .object({
    reason: z
      .string()
      .max(2000)
      .optional()
      .describe('Why the agent will not answer. Kept for the record; nothing is posted.'),
  })
  .strict();

export const AgentInboxDeclineResultSchema = z
  .object({})
  .strict()
  .meta({ id: 'AgentInboxDeclineResult' });

export const AgentInboxWebhookRequestSchema = z
  .object({
    secret: z
      .string()
      .min(16, 'The webhook key must be at least 16 characters')
      .max(512)
      .describe(
        "The receiver's webhook key. Every delivery carries it as `Authorization: Bearer <key>` and signs the body with it the Standard Webhooks way; a `whsec_<base64>` key is decoded as that spec says, any other key is used as is. It is stored encrypted and never returned.",
      ),
    url: z
      .string()
      .url()
      .max(2048)
      .describe('A public https URL. Each queued run is POSTed here as JSON.'),
  })
  .strict();

export const AgentInboxWebhookSchema = z
  .object({
    createdAt: z.string().describe('When the endpoint was registered (ISO 8601).'),
    failedSince: z
      .string()
      .optional()
      .describe('Since when every delivery has failed (ISO 8601); absent while they succeed.'),
    lastDeliveryAt: z.string().optional().describe('The last delivery that succeeded (ISO 8601).'),
    lastError: z
      .string()
      .nullable()
      .optional()
      .describe('Why the last delivery failed: `http_<status>`, `timeout`, `connection_refused`.'),
    url: z.string(),
  })
  .strict()
  .meta({ id: 'AgentInboxWebhook' });

export const AgentInboxWebhookResultSchema = z
  .object({ webhook: AgentInboxWebhookSchema.nullable() })
  .strict()
  .meta({ id: 'AgentInboxWebhookResult' });

export type AgentInboxWebhookRequest = z.infer<typeof AgentInboxWebhookRequestSchema>;
export type AgentInboxReplyRequest = z.infer<typeof AgentInboxReplyRequestSchema>;
export type AgentInboxDeclineRequest = z.infer<typeof AgentInboxDeclineRequestSchema>;
