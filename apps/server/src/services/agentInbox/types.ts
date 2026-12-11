import type { LobeChatDatabase } from '@lobechat/database';

import type { ExternalInboxEntry } from './entry';

export interface AgentInboxRun {
  /** The run's id: reply to it at `/api/v1/agent/inbox/runs/{id}/reply`. */
  id: string;
  /** Everything the agent needs to answer, as one text. */
  prompt: string;
  queuedAt: string;
  state: ExternalInboxEntry['state'];
}

/** An open run with what the owner's view adds: where it was asked and when it was taken. */
export interface AgentInboxOpenRun extends AgentInboxRun {
  /** The run answers a Channel message. */
  channel: boolean;
  takenAt?: string;
  topicId: string | null;
}

export interface AgentInboxReplyParams {
  content?: string;
  error?: { message: string; type?: string };
}

export class AgentInboxError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422 | 501,
    message: string,
  ) {
    super(message);
  }
}

/** Who is asking: the hosted agent, as its inbox key speaks for it. Checked before any call. */
export interface AgentInboxSourceContext {
  agentId: string;
  db: LobeChatDatabase;
  /** The key's owner, who owns the agent. */
  userId: string;
  workspaceId?: string;
}

/**
 * Another place a hosted agent's work can come from, besides the runs queued on its operations.
 * A deployment plugs its sources in through `@/business/server/agentInboxSources`.
 *
 * A source's run ids must be recognisable by {@link AgentInboxSource.owns} alone (a prefix of
 * its own), so a call on one run reaches exactly one source. Sources throw `AgentInboxError`
 * for a run that is not the agent's (404) or has already ended (409).
 */
export interface AgentInboxSource {
  /** Stop answering for that run: settle it with no reply. */
  decline: (
    ctx: AgentInboxSourceContext,
    runId: string,
    params: { reason?: string },
  ) => Promise<void>;
  /** The agent reads its inbox: its open runs, oldest first. Fresh ones become `taken`. */
  list: (ctx: AgentInboxSourceContext) => Promise<AgentInboxOpenRun[]>;
  owns: (runId: string) => boolean;
  /** The owner looks at the inbox: the same runs, with no side effect. */
  peek: (ctx: AgentInboxSourceContext) => Promise<AgentInboxOpenRun[]>;
  /** Post the agent's answer (or fail the run with `error`) and settle the run. */
  reply: (
    ctx: AgentInboxSourceContext,
    runId: string,
    params: AgentInboxReplyParams,
  ) => Promise<{ messageId?: string }>;
  /** The agent is working on the run; it counts as working until `expiresAt`. */
  typing: (ctx: AgentInboxSourceContext, runId: string) => Promise<{ expiresAt: string }>;
}

/**
 * What the agent registers to be woken: a public https URL and its own webhook key. Every
 * delivery carries the key both ways a receiver may check it: `Authorization: Bearer <key>` and
 * a Standard Webhooks signature (`webhook-id`, `webhook-timestamp`, `webhook-signature`) made
 * with the same key.
 */
export interface AgentInboxWebhookInput {
  /** The receiver's webhook key; `whsec_<base64>` is decoded as Standard Webhooks says. */
  secret: string;
  url: string;
}

/** A registered endpoint as the agent reads it back; the key is never returned. */
export interface AgentInboxWebhook {
  createdAt: string;
  /** Since when every delivery has failed; absent while deliveries succeed. */
  failedSince?: string;
  lastDeliveryAt?: string;
  /** The last failure: an HTTP status (`http_401`) or what went wrong on the way. */
  lastError?: string | null;
  url: string;
}
