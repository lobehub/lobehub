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

export type AgentInboxReplyRequest = z.infer<typeof AgentInboxReplyRequestSchema>;
