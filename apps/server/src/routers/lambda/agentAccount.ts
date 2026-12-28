import { AGENT_ACCOUNT_KINDS } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AgentInboxModel } from '@/database/models/agentInbox';
import type { LobeChatDatabase } from '@/database/type';
import { assertAgentUsableBy } from '@/database/utils/agent-access';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { AgentAccountService, isAgentAccountError } from '@/server/services/agentIdentity';
import { AgentInboxService } from '@/server/services/agentIdentity/inbox';
import { createDefaultAgentAccountRegistry } from '@/server/services/agentIdentity/providers';
import { agentAccountSettingsSchema } from '@/server/services/agentIdentity/wake/config';
import { assertCanEditResource } from '@/server/services/resourcePermission';

/**
 * Agent accounts — the identity assets an agent owns (mail / wallet / service)
 * and the credentials some of them carry.
 *
 * The router is a thin control plane over `AgentAccountService`: the service
 * owns provider orchestration and the model owns storage + scoping. Two rules
 * are enforced here rather than there:
 *
 * 1. Every write states which agent it acts on and proves the caller may
 *    **edit** that agent: `assertAgentUsableBy` (the visibility predicate) for
 *    the 404 a foreign private agent deserves, plus the resource ACL for the
 *    403 a `view` / `use` shared agent deserves. Looking at an agent is not
 *    permission to take over its identity.
 * 2. Installing a credential is separated from managing the account. It is the
 *    only write that stores a secret, it is write-only (nothing returns it),
 *    and a restricted API key needs `agent:credential:write` on top of
 *    `agent:write` (see `TRPC_PROCEDURE_EXTRA_SCOPES`).
 */
const agentAccountProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
  const workspaceId = opts.ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      agentAccountService: new AgentAccountService(opts.ctx.serverDB, opts.ctx.userId, {
        gateKeeper,
        registry: createDefaultAgentAccountRegistry(),
        workspaceId,
      }),
      // The inbox is scoped exactly like the accounts: by the caller's
      // ownership, so an id from someone else's inbox resolves to nothing.
      agentInboxModel: new AgentInboxModel(opts.ctx.serverDB, opts.ctx.userId, workspaceId),
    },
  });
});

const agentAccountWriteProcedure = agentAccountProcedure.use(withScopedPermission('agent:update'));

const idInput = z.object({ id: z.string().min(1) });

const capabilitiesSchema = z.object({
  login: z.boolean().optional(),
  receive: z.boolean(),
  send: z.boolean(),
  sign: z.boolean().optional(),
});

/** Non-secret display facts. `rotatedAt` is stamped by the model, not the caller. */
const credentialHintSchema = z.object({
  expiresAt: z.string().optional(),
  masked: z.string().optional(),
  username: z.string().optional(),
});

const credentialSchema = z
  .record(z.string(), z.string())
  .refine((value) => Object.keys(value).length > 0, 'credential must not be empty');

const ACCOUNT_NOT_FOUND_MESSAGE = 'Agent account not found';
const MESSAGE_NOT_FOUND_MESSAGE = 'Agent inbox message not found';

/**
 * A preferred handle for a new account — the local part of a mail address.
 *
 * Kept to the character set every provider accepts, so a rejection is the
 * provider's ("already taken") rather than a validation surprise.
 */
const prefixSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\w.-]+$/, 'prefix may only contain letters, numbers, dot, underscore and dash');

const REFUSAL_TRPC_CODES = {
  conflict: 'CONFLICT',
  invalid: 'BAD_REQUEST',
  limit: 'TOO_MANY_REQUESTS',
} as const;

/**
 * Surface a service-layer refusal as a tRPC error the caller can act on.
 *
 * Only the service's recognized refusals are translated: a handle already bound
 * or a pool with nothing left is a CONFLICT, a used-up allowance a
 * TOO_MANY_REQUESTS, a request no state would admit (a
 * mount on a managed provider, a provider-owned field) a BAD_REQUEST. Anything
 * else — a provider 5xx, a database outage, a KeyVaults misconfiguration — is
 * the server's failure, so it stays an INTERNAL_SERVER_ERROR with a sanitized
 * message: the caller can retry it, and its details stay in the server log.
 */
const mapAccountError = (error: unknown, operation: string): never => {
  if (error instanceof TRPCError) throw error;
  if (isAgentAccountError(error)) {
    throw new TRPCError({
      cause: error,
      code: REFUSAL_TRPC_CODES[error.reason],
      message: error.message,
    });
  }
  console.error(`[agentAccount:${operation}]`, error);
  throw new TRPCError({
    cause: error,
    code: 'INTERNAL_SERVER_ERROR',
    message: `Failed to ${operation} agent account`,
  });
};

type AgentAccountWriteScope = {
  agentAccountService: AgentAccountService;
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: null | string;
};

/**
 * Account writes are agent writes, and only the agent's *edit* level authorizes
 * them: an account carries an address and, through `setCredential`, a secret.
 *
 * `assertAgentUsableBy` is not enough on its own — it resolves visibility, so a
 * member who may merely view or use a public agent another member created would
 * otherwise be able to rotate that agent's credential or release its identity.
 * The resource ACL answers the actual question, and returns early outside a
 * workspace, where the model's `userId` scope already keeps rows personal.
 */
const assertCanEditAgent = async (
  scope: AgentAccountWriteScope,
  agentId: string,
): Promise<void> => {
  await assertCanEditResource({
    db: scope.serverDB,
    resourceId: agentId,
    resourceType: 'agent',
    userId: scope.userId,
    workspaceId: scope.workspaceId ?? undefined,
  });
};

/**
 * The same check for a mutation addressed by account id: resolve the account
 * first (through the service's scoped `get`, so an account outside the caller's
 * scope stays a plain 404 and the ACL never becomes an oracle for what exists),
 * then authorize the write against the agent that owns it.
 */
const assertAccountEditable = async (
  scope: AgentAccountWriteScope,
  id: string,
): Promise<string> => {
  const account = await scope.agentAccountService.get(id);
  if (!account) {
    throw new TRPCError({ code: 'NOT_FOUND', message: ACCOUNT_NOT_FOUND_MESSAGE });
  }

  await assertCanEditAgent(scope, account.agentId);

  return account.agentId;
};

/**
 * The mail plane: what the agent's mailboxes received, and sending from them.
 *
 * Server runtime for the `lobe-agent-email` tool, plus the CLI. Reads return
 * the caller's own rows only — the model scopes by ownership, so an id from
 * someone else's inbox resolves to nothing. Ingest lives on the webhook path,
 * not here: nothing in this router can fabricate a delivery.
 */
/**
 * The agent's inbox: what its accounts have received.
 *
 * Reads return the caller's own rows only — the model scopes by ownership, so
 * an id from someone else's inbox resolves to nothing. Ingest lives on the
 * webhook path, not here: nothing in this router can fabricate a delivery.
 * Opening a message is the one state change, and it is deliberately
 * auth-and-scope only rather than an `agent:update` edit — reading your own
 * mail is not a change to the agent's configuration.
 */
const emailRouter = router({
  list: agentAccountProcedure
    .input(
      z.object({
        accountId: z.string().min(1).optional(),
        agentId: z.string().min(1),
        /** Keyset cursor: the last row of the previous page. */
        before: z.object({ id: z.string().min(1), receivedAt: z.coerce.date() }).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        unreadOnly: z.boolean().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertAgentUsableBy(ctx.serverDB, input.agentId, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });

      // Summaries only: the list renders who/what/when, and `get` reads the body.
      return ctx.agentInboxModel.listSummaries(input);
    }),

  unreadCount: agentAccountProcedure
    .input(z.object({ accountId: z.string().min(1).optional(), agentId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      await assertAgentUsableBy(ctx.serverDB, input.agentId, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });

      return {
        unreadCount: await ctx.agentInboxModel.unreadCount(input.agentId, input.accountId),
      };
    }),

  /**
   * The list view of a mailbox: metadata only, never bodies.
   *
   * Search runs over what the inbox itself stores — sender, subject, the
   * short preview — so one broad query never reads every body in the
   * mailbox. Bodies are one `get` away.
   */
  search: agentAccountProcedure
    .input(
      z.object({
        accountId: z.string().min(1).optional(),
        agentId: z.string().min(1),
        /** Keyset cursor: the `nextCursor` of the previous page. */
        cursor: z.object({ id: z.string().min(1), receivedAt: z.coerce.date() }).optional(),
        from: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        query: z.string().min(1).optional(),
        since: z.coerce.date().optional(),
        subjectIncludes: z.string().min(1).optional(),
        unreadOnly: z.boolean().optional(),
        until: z.coerce.date().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertAgentUsableBy(ctx.serverDB, input.agentId, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });

      const { agentId, cursor, from, query, since, subjectIncludes, until, ...rest } = input;
      const limit = input.limit ?? 20;
      // One extra row answers "is there another page" without a second query.
      const rows = await ctx.agentInboxModel.listSummaries({
        ...rest,
        agentId,
        before: cursor,
        fromContains: from,
        limit: limit + 1,
        queryContains: query,
        receivedAfter: since,
        receivedBefore: until,
        subjectContains: subjectIncludes,
      });

      const messages = rows.slice(0, limit);
      const last = messages.at(-1);

      return {
        messages,
        nextCursor:
          rows.length > limit && last ? { id: last.id, receivedAt: last.receivedAt } : undefined,
      };
    }),

  /**
   * One conversation, oldest first — the order it is read in, and the thread
   * a reply belongs to. Reading does not mark anything read unless the caller
   * asks: a CLI user scrolling a thread has not decided it is handled.
   */
  thread: agentAccountProcedure
    .input(
      z.object({
        accountId: z.string().min(1).optional(),
        agentId: z.string().min(1),
        limit: z.number().int().min(1).max(100).optional(),
        markRead: z.boolean().optional(),
        threadKey: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertAgentUsableBy(ctx.serverDB, input.agentId, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });

      const rows = await ctx.agentInboxModel.list({
        accountId: input.accountId,
        agentId: input.agentId,
        limit: input.limit ?? 20,
        threadKey: input.threadKey,
      });

      const messages = [...rows].reverse();

      if (input.markRead) {
        const unread = messages.filter((message) => !message.readAt).map((message) => message.id);
        if (unread.length > 0) await ctx.agentInboxModel.markRead(unread);
      }

      return messages;
    }),

  /**
   * Send a message from one of the agent's own mailboxes.
   *
   * This is the *user* speaking as their agent, so it does not go through the
   * tool's outbound approval — that gate exists to stop an agent acting on
   * mail from a stranger. The service still enforces what the account may do
   * (`capabilities.send`) and that the caller may use the agent at all.
   */
  send: agentAccountProcedure
    .input(
      z.object({
        accountId: z.string().min(1).optional(),
        agentId: z.string().min(1),
        subject: z.string().max(998).optional(),
        text: z.string().min(1),
        threadKey: z.string().min(1).optional(),
        to: z.string().min(3),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertAgentUsableBy(ctx.serverDB, input.agentId, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });

      // Only a live mailbox is an outbound channel: a revoked or suspended
      // address keeps its row for audit but cannot send.
      const mailboxes = (
        await ctx.agentAccountService.list({ agentId: input.agentId, kind: 'mail' })
      ).filter((item) => item.status === 'active');
      const account = input.accountId
        ? mailboxes.find(
            (item) => item.id === input.accountId || item.identifier === input.accountId,
          )
        : mailboxes.find((item) => item.capabilities.send);

      if (!account) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: input.accountId
            ? `No mailbox ${input.accountId} is owned by this agent`
            : 'This agent has no send-capable mailbox yet',
        });
      }
      if (!account.capabilities.send) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Mailbox ${account.identifier} is receive-only and cannot send`,
        });
      }

      const { providerMessageId } = await ctx.agentAccountService
        .send(account.id, {
          subject: input.subject,
          text: input.text,
          threadKey: input.threadKey,
          to: input.to,
        })
        .catch((error) => {
          // Only the recognized refusals are restated; the provider's own reason for anything
          // else (a malformed recipient, say) still reaches the caller as it is.
          if (isAgentAccountError(error)) mapAccountError(error, 'send');
          throw error;
        });

      // The mail is out; recording it is bookkeeping. A failure here must not
      // turn a successful send into a reported failure.
      await new AgentInboxService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined)
        .recordSentMail({
          account,
          providerMessageId,
          subject: input.subject,
          text: input.text,
          threadKey: input.threadKey,
          to: [{ address: input.to }],
        })
        .catch((error) => {
          console.error('[agentAccount:send] sent mail not recorded:', error);
        });

      return { from: account.identifier, providerMessageId };
    }),

  get: agentAccountProcedure.input(idInput).query(async ({ ctx, input }) => {
    const message = await ctx.agentInboxModel.findEntryById(input.id);
    if (!message) {
      throw new TRPCError({ code: 'NOT_FOUND', message: MESSAGE_NOT_FOUND_MESSAGE });
    }
    return message;
  }),

  markRead: agentAccountProcedure
    .input(z.object({ ids: z.array(z.string().min(1)).min(1).max(200) }))
    .mutation(async ({ ctx, input }) => ({
      count: await ctx.agentInboxModel.markRead(input.ids),
    })),

  markAllRead: agentAccountProcedure
    .input(z.object({ accountId: z.string().min(1).optional(), agentId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      await assertAgentUsableBy(ctx.serverDB, input.agentId, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });

      return { count: await ctx.agentInboxModel.markAllRead(input.agentId, input.accountId) };
    }),
});

export const agentAccountRouter = router({
  /**
   * The accounts in the caller's scope. Credentials are structurally absent —
   * a list answers "which identities exist and do they have a secret", never
   * "what is the secret".
   */
  list: agentAccountProcedure
    .input(
      z
        .object({
          agentId: z.string().min(1).optional(),
          kind: z.enum(AGENT_ACCOUNT_KINDS).optional(),
          provider: z.string().min(1).optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => ctx.agentAccountService.list(input)),

  get: agentAccountProcedure.input(idInput).query(async ({ ctx, input }) => {
    const account = await ctx.agentAccountService.get(input.id);
    if (!account) {
      throw new TRPCError({ code: 'NOT_FOUND', message: ACCOUNT_NOT_FOUND_MESSAGE });
    }
    return account;
  }),

  /**
   * Mount an account the caller already holds a handle for (a `user`-provided
   * login, or one issued out of band). Deliberately takes no credential: the
   * only way a secret enters an account is {@link setCredential}.
   */
  create: agentAccountWriteProcedure
    .input(
      z.object({
        agentId: z.string().min(1),
        capabilities: capabilitiesSchema.optional(),
        displayName: z.string().min(1).optional(),
        identifier: z.string().min(1),
        kind: z.enum(AGENT_ACCOUNT_KINDS),
        metadata: z.record(z.string(), z.unknown()).optional(),
        provider: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertAgentUsableBy(ctx.serverDB, input.agentId, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });
      await assertCanEditAgent(ctx, input.agentId);

      try {
        return await ctx.agentAccountService.create(input);
      } catch (error) {
        mapAccountError(error, 'create');
      }
    }),

  /**
   * Ask a provider to issue a brand-new account (a lobe.id inbox) and persist
   * it. A provider-issued secret — an inbox signing key — is stored encrypted
   * and never returned, exactly like a caller-supplied one.
   *
   * `prefix` is a *preference*, not a contract: a mail inbox is opened at
   * `<prefix>@…` when the provider can honour it. The response always carries
   * the identifier that was actually issued, so the caller shows the real
   * address rather than the one it asked for.
   */
  provision: agentAccountWriteProcedure
    .input(
      z.object({
        agentId: z.string().min(1),
        displayName: z.string().min(1).optional(),
        prefix: prefixSchema.optional(),
        provider: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertAgentUsableBy(ctx.serverDB, input.agentId, {
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });
      await assertCanEditAgent(ctx, input.agentId);

      try {
        return await ctx.agentAccountService.provision(input);
      } catch (error) {
        mapAccountError(error, 'provision');
      }
    }),

  /**
   * Patch the non-secret fields. `status` is NOT patchable here: moving an
   * account out of service has to release it on the provider first, which is
   * what {@link revoke} does.
   */
  update: agentAccountWriteProcedure
    .input(
      idInput.extend({
        capabilities: capabilitiesSchema.optional(),
        displayName: z.string().nullable().optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        /** The owner's own settings (wake rules); patchable whoever provides the account. */
        settings: agentAccountSettingsSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...patch } = input;
      await assertAccountEditable(ctx, id);

      // A managed provider owns the account's metadata: that refusal is a 400.
      const updated = await ctx.agentAccountService
        .update(id, patch)
        .catch((error: unknown) => mapAccountError(error, 'update'));
      if (!updated) {
        throw new TRPCError({ code: 'NOT_FOUND', message: ACCOUNT_NOT_FOUND_MESSAGE });
      }
      return { id: updated, success: true as const };
    }),

  /**
   * Install or rotate the account's credential. Write-only: the response
   * reports that a secret now exists, never what it is. A restricted API key
   * must additionally hold `agent:credential:write`.
   */
  setCredential: agentAccountWriteProcedure
    .input(
      idInput.extend({
        credential: credentialSchema,
        hint: credentialHintSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, credential, hint } = input;
      await assertAccountEditable(ctx, id);

      const updated = await ctx.agentAccountService.setCredential(id, credential, hint);
      if (!updated) {
        throw new TRPCError({ code: 'NOT_FOUND', message: ACCOUNT_NOT_FOUND_MESSAGE });
      }
      return { hasCredential: true, id: updated, success: true as const };
    }),

  /**
   * Release the account (provider side first, when the provider is still
   * configured) and purge its credential.
   */
  revoke: agentAccountWriteProcedure
    .input(
      idInput.extend({
        purgeCredential: z.boolean().optional(),
        release: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...options } = input;
      await assertAccountEditable(ctx, id);

      const revoked = await ctx.agentAccountService.revoke(id, options);
      if (!revoked) {
        throw new TRPCError({ code: 'NOT_FOUND', message: ACCOUNT_NOT_FOUND_MESSAGE });
      }
      return { id: revoked, success: true as const };
    }),

  /**
   * The mail plane, mounted under its own name.
   *
   * `inbox` stays as an alias: the path was public, and a model taught the old
   * one (or a script written against it) should keep working. New callers use
   * `email`.
   */
  email: emailRouter,
  inbox: emailRouter,
});
