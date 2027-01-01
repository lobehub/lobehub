import type { LinqWebhookDedupeStore } from '@lobechat/agent-address-linq';
import { createInMemoryLinqWebhookDedupeStore } from '@lobechat/agent-address-linq';
import type { EmailMessageDetail, EmailWebhookEvent } from '@lobechat/agent-address-mail';
import {
  checkInboundEmail,
  LobeMailApiClient,
  LobeMailApiError,
  markdownToHtml,
  markdownToPlainText,
  parseRawHeaders,
  stripQuotedReply,
  verifyAgentMailSignature,
} from '@lobechat/agent-address-mail';
import type {
  AgentAccountInboundEvent,
  AgentAccountInboundMessage,
  AgentAccountInboundRequest,
  AgentAccountOutboundMessage,
  AgentAccountProvider,
  AgentAccountProvisionInput,
  AgentAccountProvisionResult,
  AgentAccountRef,
} from '@lobechat/types';

import type { AgentAccountErrorCode } from '../errors';
import { AgentAccountError } from '../errors';

/** Server-side configuration for the Agent Mail (`lobe.id`) provider. */
export interface AgentMailProviderConfig {
  /** REST base override. Defaults to the package's `https://api.lobe.id`. */
  apiBaseUrl?: string;
  /** Agent Mail API key (`am_…`). */
  apiKey: string;
  /**
   * Replay store keyed by webhook event id. The claim-store shape is
   * transport-neutral, so the bounded in-memory store Linq ships is reused as
   * the single-process default; the deployment registry injects the shared
   * Redis-backed one.
   */
  dedupeStore?: LinqWebhookDedupeStore;
  /** Injected fetch, for tests and offline acceptance. */
  fetchImpl?: typeof fetch;
  /** Injectable clock, in milliseconds (webhook signature tolerance). */
  now?: () => number;
  /**
   * Shared webhook signing secret. Used only when the account itself carries no
   * per-inbox secret; a per-account secret always wins.
   */
  webhookSecret?: string;
  /**
   * Public HTTPS endpoint to register for this inbox. When present, provisioning
   * also creates the webhook and stores its one-time secret as the account
   * credential. Without a reachable public URL there is nothing to register, so
   * provisioning stays inbox-only.
   */
  webhookUrl?: string;
}

const parse = <T>(body: string): T | undefined => {
  try {
    return JSON.parse(body) as T;
  } catch {
    return undefined;
  }
};

/** Mask a secret for the non-secret hint — enough to tell two apart, never to use. */
const maskSecret = (secret: string): string =>
  secret.length <= 4 ? '••••' : `••••${secret.slice(-4)}`;

/**
 * How long an accepted event id is remembered. Comfortably wider than the
 * signature tolerance, so a captured delivery cannot be replayed while its
 * signature still verifies.
 */
const EVENT_ID_TTL_SECONDS = 24 * 60 * 60;

/**
 * Process-wide default replay store. The deployment builds a fresh registry —
 * and so a fresh provider — for every webhook request, so a store created per
 * provider would forget each claim as soon as the request ended.
 */
const defaultDedupeStore = createInMemoryLinqWebhookDedupeStore();

/**
 * Limit refusals in words for the person or the agent that hit them. The
 * provider's own text names its internal end-user id and is written for the
 * platform, so it is never passed on.
 *
 * `inbox_limit_reached` (the whole deployment is out of mailboxes) is left out
 * on purpose: nobody but the operator can act on it, so it stays a logged
 * server error.
 */
const LIMIT_REFUSALS: Record<string, { code: AgentAccountErrorCode; message: string }> = {
  daily_send_limit_reached: {
    code: 'send_limit_reached',
    message: 'Mail sending is paused because the service reached its daily limit. Try again later.',
  },
  end_user_inbox_limit_reached: {
    code: 'account_limit_reached',
    message:
      'The user already has as many mailboxes as one person can have. Release one that is no longer used, then try again.',
  },
  end_user_send_limit_reached: {
    code: 'send_limit_reached',
    message:
      'The daily sending limit is used up. It is shared by all mailboxes the same person opened and counts the last 24 hours. Try again later.',
  },
  inbox_send_rate_limited: {
    code: 'send_limit_reached',
    message: 'This mailbox reached its hourly sending limit. Try again within an hour.',
  },
};

/** Restate a limit refusal; every other error is passed through untouched. */
const toLimitError = (error: unknown): unknown => {
  const refusal =
    error instanceof LobeMailApiError && error.code ? LIMIT_REFUSALS[error.code] : undefined;
  return refusal ? new AgentAccountError(refusal.code, refusal.message) : error;
};

const messageIdOf = (detail: { id?: string } | null | undefined): string => detail?.id ?? '';

/**
 * The Agent Mail (`lobe.id`) provider: an agent's own `mail` address.
 *
 * Thin by design — every byte of protocol work (REST, signature over the raw
 * body, quoted-history stripping, loop protection) already lives in
 * `@lobechat/agent-address-mail`. This layer only translates the provider
 * contract into those calls and declares what a mail account can do.
 */
export const createAgentMailProvider = (
  config: AgentMailProviderConfig,
): AgentAccountProvider<'mail'> => {
  const client = new LobeMailApiClient({
    apiKey: config.apiKey,
    baseUrl: config.apiBaseUrl,
    fetchImpl: config.fetchImpl,
  });

  const dedupeStore = config.dedupeStore ?? defaultDedupeStore;

  const inboxIdOf = (ref: AgentAccountRef): string => {
    const fromMetadata = ref.metadata?.inboxId;
    return typeof fromMetadata === 'string' && fromMetadata.length > 0
      ? fromMetadata
      : ref.identifier;
  };

  /**
   * Answer `providerMessageId` as the account behind `ref`.
   *
   * The reply route acts on the inbox that owns the message, not on the inbox
   * the caller asked us to send from — and one deployment API key spans every
   * inbox. Replying to an id from another account would therefore speak as that
   * account, skipping the lifecycle and capability checks this call already
   * passed for `ref`. The target is resolved first and refused unless it lives
   * in this account's inbox.
   */
  const replyInOwningInbox = async (
    ref: AgentAccountRef,
    providerMessageId: string,
    body: { html: string; text: string },
  ): Promise<EmailMessageDetail> => {
    const inboxId = inboxIdOf(ref);
    const target = await client.getMessage(providerMessageId);
    if (target.inboxId !== inboxId) {
      throw new AgentAccountError(
        'reply_target_not_owned',
        `Message ${providerMessageId} belongs to another agent's inbox, so it cannot be ` +
          `answered as ${inboxId}. Reply from the account that received it.`,
      );
    }

    return client.replyToMessage(providerMessageId, body);
  };

  return {
    /** A mailbox can receive and send, and nothing else today. */
    capabilities: { receive: true, send: true },
    kind: 'mail',
    provider: 'agent-mail',

    provision: async (input: AgentAccountProvisionInput): Promise<AgentAccountProvisionResult> => {
      // `clientId` is the mail API's idempotency key: a retry for the same agent
      // and prefix gets the inbox it already opened instead of a second, billable
      // one, while a different prefix is a further mailbox the agent asked for.
      const inbox = await client
        .createInbox({
          clientId: input.prefix ? `${input.agentId}-${input.prefix}` : input.agentId,
          displayName: input.displayName,
          // The provider's per-person limits count by this key, so it is the person: keyed by
          // agent, creating another agent would hand out a fresh allowance.
          endUserId: `user:${input.userId}`,
          // The address belongs to the person, not to the agent that asked for it: a released
          // handle can be reopened through another agent of the same user, and never by anyone
          // else.
          ownerId: input.userId,
          // The caller's preferred local part. The provider either honours it or
          // answers with the address it minted — never a silent substitute.
          username: input.prefix,
        })
        .catch((error) => {
          // A prefix the provider refuses is the caller's to fix, not a broken server: answer it
          // as the conflict it is, with the provider's own reason, instead of a generic 500.
          if (error instanceof LobeMailApiError && error.status === 409)
            throw new AgentAccountError('identifier_taken', error.detail || error.message);
          throw toLimitError(error);
        });
      const identity: AgentAccountProvisionResult = {
        identifier: inbox.address,
        metadata: { clientId: inbox.clientId ?? null, inboxId: inbox.id },
      };

      // A live row already routes on this inbox: an earlier attempt committed
      // and only its response was lost. That row holds the webhook secret, so
      // registering again would only mint a second webhook whose secret nothing
      // stores. Hand back the inbox; the service reconciles to the live row.
      if (await input.isIdentifierHeld?.(inbox.address)) return identity;

      let credential: Record<string, string> | undefined;
      let credentialHint: AgentAccountProvisionResult['credentialHint'];

      if (config.webhookUrl) {
        let webhook: Awaited<ReturnType<typeof client.createWebhook>>;
        try {
          webhook = await client.createWebhook({ inboxId: inbox.id, url: config.webhookUrl });
        } catch (error) {
          // The inbox already exists but nothing will ever point at it: the
          // service only learns about an account once provision returns. Hand
          // it back here, or every retry during a webhook outage leaks one.
          //
          // Unless a concurrent request already bound it. `clientId` is
          // deterministic per agent, so two provisioning calls for the same
          // agent get this same inbox; if the other one committed an account
          // before this webhook call failed, deleting the inbox here would
          // dismantle a live mailbox the service is happily routing.
          if (!(await input.isIdentifierHeld?.(inbox.address))) {
            await client.deleteInbox(inbox.id).catch(() => undefined);
          }
          throw error;
        }
        if (webhook.secret) {
          credential = { webhookSecret: webhook.secret };
          credentialHint = { masked: maskSecret(webhook.secret) };
        }
      }

      return { ...identity, credential, credentialHint };
    },

    release: async (ref: AgentAccountRef): Promise<void> => {
      try {
        await client.deleteInbox(inboxIdOf(ref));
      } catch (error) {
        // Release is idempotent by contract: an inbox that is already gone is
        // exactly the state a release asks for, so a retried revoke succeeds.
        if (error instanceof LobeMailApiError && error.status === 404) return;
        throw error;
      }
    },

    releaseInbound: async (eventId: string): Promise<void> => {
      await dedupeStore.release?.(eventId);
    },

    send: async (
      ref: AgentAccountRef,
      message: AgentAccountOutboundMessage,
    ): Promise<{ providerMessageId: string }> => {
      // An agent's reply is Markdown; email is HTML. Render both bodies from
      // the same token walk so the `text/html` part and its `text/plain`
      // alternative never disagree about the content — the plain-text half is
      // also what a non-HTML client (and every quote-stripper downstream)
      // reads. Rendering happens here, at the provider boundary, so nothing
      // above has to know the transport is HTML at all.
      const html = markdownToHtml(message.text);
      const text = markdownToPlainText(message.text);

      // Answering a specific message goes through the reply route: the mail API
      // threads it (`In-Reply-To`/`References`, recipients inherited), while
      // `sendMessage` would open a second conversation carrying the same subject
      // and drop the human's thread. `threadKey` is the RFC root key, which is
      // not a message id, so it cannot address the reply.
      const sending = message.replyToProviderMessageId
        ? replyInOwningInbox(ref, message.replyToProviderMessageId, { html, text })
        : client.sendMessage(inboxIdOf(ref), {
            html,
            subject: message.subject ?? '',
            text,
            to: message.to,
          });
      const detail = await sending.catch((error) => {
        throw toLimitError(error);
      });

      return { providerMessageId: messageIdOf(detail) };
    },

    resolveInboundIdentifier: (request: AgentAccountInboundRequest): string | undefined => {
      const event = parse<EmailWebhookEvent>(request.body);
      return event?.data?.inbox?.address || undefined;
    },

    verifyInbound: async (
      request: AgentAccountInboundRequest,
      ref: AgentAccountRef,
    ): Promise<AgentAccountInboundEvent | null> => {
      const secret = ref.credential?.webhookSecret ?? config.webhookSecret;
      if (!secret) return null;

      const verified = verifyAgentMailSignature({
        body: request.body,
        header: request.headers['x-agentmail-signature'],
        now: config.now?.(),
        secret,
      });
      if (!verified) return null;

      const event = parse<EmailWebhookEvent>(request.body);
      if (!event?.id || !event.data?.message?.id) return null;

      // Signature first, then the claim: claiming before verifying would let an
      // unauthenticated caller burn ids and suppress real deliveries.
      const fresh = await dedupeStore.claim(event.id, EVENT_ID_TTL_SECONDS);

      const accepted = {
        eventId: event.id,
        occurredAt: event.createdAt ? new Date(event.createdAt) : undefined,
        payload: event,
        type: event.type,
      };
      return fresh ? accepted : { ...accepted, duplicate: true };
    },

    normalizeInbound: async (
      event: AgentAccountInboundEvent,
      ref: AgentAccountRef,
    ): Promise<AgentAccountInboundMessage | null> => {
      const payload = event.payload as EmailWebhookEvent;
      const inboxAddress = payload.data?.inbox?.address ?? ref.identifier;
      const summaryId = payload.data?.message?.id;
      if (!summaryId) return null;

      // The webhook carries only a summary; the body (and the raw source the
      // header-based loop guard needs) must be fetched back.
      let detail: Awaited<ReturnType<typeof client.getMessage>>;
      try {
        detail = await client.getMessage(summaryId);
      } catch (error) {
        // The event id was claimed in verifyInbound. Give it back so the
        // provider's retry is processed rather than acknowledged as a
        // duplicate — otherwise one transient fetch failure drops the email.
        await dedupeStore.release?.(event.eventId);
        throw error;
      }
      // The fetch back runs with the deployment key, so it is not scoped to
      // this account's inbox: the summary only names a message id. An editor
      // who installs their own webhook secret could otherwise pair their own
      // inbox address with a foreign message id and be handed its contents.
      if (detail.inboxId !== inboxIdOf(ref)) return null;

      const raw = await client.getRawMessage(summaryId);
      const headers = raw ? parseRawHeaders(raw) : null;

      const from = detail.from?.address ?? '';
      const decision = checkInboundEmail({
        from,
        headers,
        inboxAddress,
        subject: detail.subject,
      });
      // Autoresponders, bounces and mailing lists are never *dropped*: the
      // mail still lands in the inbox for the agent to read. The verdict only
      // withholds the automatic wake — answering them is how an agent talks to
      // a robot forever.
      const wakeSuppressedReason = decision.ignored ? decision.reason : undefined;

      // The mail API serves attachment bytes only behind the deployment's API
      // key, so the URL is that endpoint: it names the message and index the
      // bytes are retrieved by, rather than a link anyone can open.
      const attachments = (detail.attachments ?? []).map((attachment) => ({
        mimeType: attachment.contentType || 'application/octet-stream',
        name: attachment.filename ?? undefined,
        size: attachment.size,
        url: `${client.baseUrl}/v1/messages/${encodeURIComponent(detail.id)}/attachments/${attachment.index}`,
      }));

      const addresses = (list: Array<{ address: string; name?: string }> | null | undefined) =>
        (list ?? []).map(({ address, name }) => (name ? { address, name } : { address }));

      return {
        attachments: attachments.length > 0 ? attachments : undefined,
        from,
        mail: {
          attachments: (detail.attachments ?? []).map((attachment) => ({
            contentType: attachment.contentType,
            filename: attachment.filename ?? undefined,
            index: attachment.index,
            size: attachment.size,
          })),
          cc: addresses(detail.cc),
          fromName: detail.from?.name || undefined,
          inReplyTo: detail.inReplyTo ?? undefined,
          messageId: detail.messageId ?? undefined,
          references: detail.references ?? [],
          replyTo: addresses(detail.replyTo),
          to: addresses(detail.to),
        },
        providerMessageId: detail.id,
        receivedAt: new Date(detail.receivedAt),
        subject: detail.subject ?? undefined,
        text: detail.text ? stripQuotedReply(detail.text) : '',
        threadKey: detail.references?.[0] ?? detail.messageId ?? undefined,
        to: inboxAddress,
        wakeSuppressedReason,
      };
    },
  };
};
