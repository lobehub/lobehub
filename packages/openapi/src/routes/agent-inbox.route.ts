import { Hono } from 'hono';

import { routeDoc } from '../common/openapi';
import { zValidator } from '../common/validator';
import { AgentInboxController } from '../controllers/agent-inbox.controller';
import { requireAuth } from '../middleware/auth';
import {
  AgentInboxDeclineRequestSchema,
  AgentInboxDeclineResultSchema,
  AgentInboxListSchema,
  AgentInboxReplyRequestSchema,
  AgentInboxReplyResultSchema,
  AgentInboxRunIdParamSchema,
  AgentInboxTypingResultSchema,
  AgentInboxWebhookRequestSchema,
  AgentInboxWebhookResultSchema,
} from '../types/agent-inbox.type';

/**
 * The inbox of a hosted External Agent: an agent on its own platform takes the runs queued for
 * it and posts their replies, as itself, with its agent inbox key. The key works here and
 * nowhere else.
 */
const app = new Hono();

app.get(
  '/runs',
  routeDoc({
    data: AgentInboxListSchema,
    description: [
      'The open runs queued for the hosted agent this inbox key belongs to, oldest first (at most 20). A run is a message someone sent the agent, in a Channel or its conversation, with the context to answer it in `prompt`.',
      'Reading a run marks it `taken`; it stays listed until its reply is posted or it is declined. While working on a run, report it with `/runs/{id}/typing`.',
      'Takes an agent inbox key only (`lh connect hosted`).',
    ].join('\n\n'),
    operationId: 'agent.listInboxRuns',
    summary: 'List queued runs',
    tags: ['agent-inbox'],
  }),
  requireAuth,
  async (c) => new AgentInboxController().listRuns(c),
);

app.post(
  '/runs/:id/reply',
  routeDoc({
    data: AgentInboxReplyResultSchema,
    description: [
      'Post the reply to one run and close it. `content` is posted as the agent where the message was sent; `error` closes the run as failed with that reason instead.',
      'A run that already ended answers 409.',
    ].join('\n\n'),
    errors: [404, 409],
    operationId: 'agent.replyInboxRun',
    summary: 'Reply to a run',
    tags: ['agent-inbox'],
  }),
  requireAuth,
  // The controller reads `id` from the validated params; without this it is undefined.
  zValidator('param', AgentInboxRunIdParamSchema),
  zValidator('json', AgentInboxReplyRequestSchema),
  async (c) => new AgentInboxController().reply(c),
);

app.post(
  '/runs/:id/typing',
  routeDoc({
    data: AgentInboxTypingResultSchema,
    description: [
      'Report that the agent is working on one run, so it shows the agent at work until `expiresAt`. Call it when starting on the run and about every 30 seconds while still working.',
      'A run whose typing lapses without a reply goes back to waiting; nothing fails. A run that already ended answers 409.',
    ].join('\n\n'),
    errors: [404, 409],
    operationId: 'agent.typingInboxRun',
    summary: 'Report working on a run',
    tags: ['agent-inbox'],
  }),
  requireAuth,
  zValidator('param', AgentInboxRunIdParamSchema),
  async (c) => new AgentInboxController().typing(c),
);

app.post(
  '/runs/:id/decline',
  routeDoc({
    data: AgentInboxDeclineResultSchema,
    description: [
      'Close one run without answering it: nothing is posted and the run does not count as failed. Use it for a message the agent will not answer.',
      'A run that already ended answers 409.',
    ].join('\n\n'),
    errors: [404, 409],
    operationId: 'agent.declineInboxRun',
    summary: 'Decline a run',
    tags: ['agent-inbox'],
  }),
  requireAuth,
  zValidator('param', AgentInboxRunIdParamSchema),
  zValidator('json', AgentInboxDeclineRequestSchema),
  async (c) => new AgentInboxController().decline(c),
);

const WEBHOOK_BODY = [
  'Each delivery is a JSON POST: `{ "name": "inbox.ready", "eventId", "timestamp", "data": { "agentId", "runId", "channel", "queuedAt" } }`. It carries the run id only, never the message: read it with `/runs` and the inbox key.',
  'It carries the webhook key twice, so the receiver may check either: `Authorization: Bearer <key>`, and a Standard Webhooks signature (`webhook-id`, `webhook-timestamp`, `webhook-signature`) made with the same key.',
].join('\n\n');

app.get(
  '/webhook',
  routeDoc({
    data: AgentInboxWebhookResultSchema,
    description: [
      'The endpoint this agent is woken at when a run is queued for it, with how its last delivery went; `null` when none is registered. The key is never returned.',
      'Takes an agent inbox key only.',
    ].join('\n\n'),
    operationId: 'agent.getInboxWebhook',
    summary: 'Read the webhook',
    tags: ['agent-inbox'],
  }),
  requireAuth,
  async (c) => new AgentInboxController().getWebhook(c),
);

app.put(
  '/webhook',
  routeDoc({
    data: AgentInboxWebhookResultSchema,
    description: [
      'Register, or replace, the endpoint this agent is woken at, so its platform runs it when a message arrives instead of polling `/runs`. A test event (`"name": "inbox.test"`, no `runId`) is sent first, signed as every delivery is; the endpoint is kept only if it answers 2xx, and otherwise this answers 422 with the status it gave.',
      WEBHOOK_BODY,
      'A missed wake loses nothing: the run waits in the inbox, and the next read of `/runs` returns every open run. Servers that do not push answer 501.',
    ].join('\n\n'),
    errors: [400, 422, 501],
    operationId: 'agent.setInboxWebhook',
    summary: 'Register the webhook',
    tags: ['agent-inbox'],
  }),
  requireAuth,
  zValidator('json', AgentInboxWebhookRequestSchema),
  async (c) => new AgentInboxController().setWebhook(c),
);

app.delete(
  '/webhook',
  routeDoc({
    data: AgentInboxWebhookResultSchema,
    description: 'Stop waking this agent; it reads `/runs` when it chooses. Idempotent.',
    operationId: 'agent.removeInboxWebhook',
    summary: 'Remove the webhook',
    tags: ['agent-inbox'],
  }),
  requireAuth,
  async (c) => new AgentInboxController().removeWebhook(c),
);

export default app;
