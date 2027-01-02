import type { QuotaAgentAvailability, QuotaDeviceAccount } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import {
  AgentAccountBindingModel,
  AgentProviderAccountModel,
  AgentQuotaWindowModel,
} from '@/database/models/agentQuota';
import { DeviceModel } from '@/database/models/device';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { AccountNotSignedInOnDeviceError, AgentQuotaService } from '@/server/services/agentQuota';
import { resolveDeviceRowId } from '@/server/services/agentQuota/resolveDeviceRowId';
import { CodexHostedLoginService } from '@/server/services/codexHostedLogin';
import { deviceGateway } from '@/server/services/deviceGateway';

import { assertWorkspaceRowManageable } from './_helpers/assertWorkspaceRowManageable';
import { assertWorkspaceDeviceVisible } from './deviceWorkspaceGuard';

/**
 * Workspace scope only after membership is confirmed: the models below are built
 * from `ctx.workspaceId`, so the workspace check has to run before them.
 */
const quotaProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const workspaceId = ctx.workspaceId ?? undefined;
  return opts.next({
    ctx: {
      deviceModel: new DeviceModel(ctx.serverDB, ctx.userId, workspaceId),
      accountModel: new AgentProviderAccountModel(ctx.serverDB, ctx.userId, workspaceId),
      bindingModel: new AgentAccountBindingModel(ctx.serverDB, ctx.userId, workspaceId),
      quotaService: new AgentQuotaService(ctx.serverDB, ctx.userId, workspaceId),
      windowModel: new AgentQuotaWindowModel(ctx.serverDB, ctx.userId, workspaceId),
    },
  });
});

const providerSchema = z.enum(['claude-code', 'codex', 'kimi-code']);

/** `devices.id` of a device the client names by its gateway id; see `resolveDeviceRowId`. */
const deviceRowIdOf = (
  ctx: { deviceModel: DeviceModel; workspaceId?: string | null },
  gatewayDeviceId: string | undefined,
) => resolveDeviceRowId(ctx.deviceModel, ctx.workspaceId, gatewayDeviceId);

/** Like `deviceRowIdOf`, for writes that cannot proceed without the device. */
const requireDeviceRowId = async (
  ctx: { deviceModel: DeviceModel; workspaceId?: string | null },
  gatewayDeviceId: string,
): Promise<string> => {
  const id = await deviceRowIdOf(ctx, gatewayDeviceId);
  if (!id) throw new TRPCError({ code: 'NOT_FOUND', message: 'Device not found' });
  return id;
};

/**
 * Refuse an account id the caller cannot see. Writes (binding, switching,
 * editing, deleting) and active-run listings always require direct account
 * visibility so private accounts stay strictly under their owner's control.
 */
const requireVisibleAccount = async (
  ctx: { accountModel: AgentProviderAccountModel },
  accountId: string,
): Promise<void> => {
  if (!(await ctx.accountModel.findById(accountId)))
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Account not found' });
};

/**
 * Read `workspaceRole` through an optional field because the OSS
 * `wsCompatProcedure` stub does not type it (Cloud's override injects it).
 */
const workspaceRoleOf = (ctx: {
  userId: string;
  workspaceRole?: WorkspaceRole;
}): WorkspaceRole | undefined => ctx.workspaceRole;

/**
 * Authorize read-only quota usage & history queries: allow either direct
 * account visibility or read-only access derived from an operable device /
 * accessible agent in the same workspace.
 */
const requireReadableAccount = async (
  ctx: {
    accountModel: AgentProviderAccountModel;
    quotaService: AgentQuotaService;
    userId: string;
    workspaceRole?: WorkspaceRole;
  },
  input: { accountId: string; agentId?: string; deviceId?: string },
): Promise<void> => {
  if (!input.agentId && !input.deviceId) {
    await requireVisibleAccount(ctx, input.accountId);
    return;
  }
  const readable = await ctx.quotaService.canReadAccount(input.accountId, {
    agentId: input.agentId,
    deviceId: input.deviceId,
    workspaceRole: workspaceRoleOf(ctx),
  });
  if (!readable) throw new TRPCError({ code: 'NOT_FOUND', message: 'Account not found' });
};

const readingSchema = z.object({
  capturedAt: z.number(),
  windowMinutes: z.number().int().positive().optional(),
  limitName: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
  limitType: z.string(),
  rateLimited: z.boolean().optional(),
  resetsAt: z.number().nullable(),
  scopeKey: z.string(),
  severity: z.string().optional(),
  utilization: z.number(),
});

export const agentQuotaRouter = router({
  /** Refresh on the execution device and publish its sample to the account quota layer. */
  refreshCodexQuota: quotaProcedure
    .input(
      z.object({
        command: z.string().optional(),
        deviceId: z.string(),
        env: z.record(z.string(), z.string()).optional(),
        force: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.workspaceId) await assertWorkspaceDeviceVisible(ctx.deviceModel, input.deviceId);
      const snapshot = await deviceGateway.codexQuota({
        ...input,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });
      if (snapshot?.status !== 'ok' || !snapshot.identity?.externalAccountId)
        return snapshot ?? null;
      const account = await ctx.accountModel.findByExternalId(
        'codex',
        snapshot.identity.externalAccountId,
      );
      const latest = account ? await ctx.quotaService.listLatestReadings(account.id) : [];
      const readings = (snapshot.readings ?? []).filter(
        (reading) =>
          !latest.some(
            (previous) =>
              previous.limitType === reading.limitType &&
              previous.scopeKey === reading.scopeKey &&
              previous.capturedAt >= reading.capturedAt,
          ),
      );
      const device =
        (ctx.workspaceId
          ? await ctx.deviceModel.findWorkspaceDeviceById(input.deviceId)
          : undefined) ?? (await ctx.deviceModel.findByDeviceId(input.deviceId));
      // Ingest even when every reading is already stored (a cached sample): the
      // sample still proves the login is on this device, which the account pool
      // routes by, and the ingest records it.
      if (readings.length || device)
        await ctx.quotaService.ingestSnapshot({
          deviceId: device?.id,
          identity: snapshot.identity,
          provider: 'codex',
          readings,
        });
      return snapshot;
    }),

  /** Refresh on the execution device and publish its sample to the account quota layer. */
  refreshKimiCodeQuota: quotaProcedure
    .input(
      z.object({
        deviceId: z.string(),
        env: z.record(z.string(), z.string()).optional(),
        force: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (ctx.workspaceId) await assertWorkspaceDeviceVisible(ctx.deviceModel, input.deviceId);
      const snapshot = await deviceGateway.kimiCodeQuota({
        ...input,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });
      if (
        snapshot?.status !== 'ok' ||
        !snapshot.identity?.externalAccountId ||
        !snapshot.readings?.length
      )
        return snapshot ?? null;
      const account = await ctx.accountModel.findByExternalId(
        'kimi-code',
        snapshot.identity.externalAccountId,
      );
      const latest = account ? await ctx.quotaService.listLatestReadings(account.id) : [];
      const readings = snapshot.readings.filter(
        (reading) =>
          !latest.some(
            (previous) =>
              previous.limitType === reading.limitType &&
              previous.scopeKey === reading.scopeKey &&
              previous.capturedAt >= reading.capturedAt,
          ),
      );
      if (readings.length) {
        const device =
          (ctx.workspaceId
            ? await ctx.deviceModel.findWorkspaceDeviceById(input.deviceId)
            : undefined) ?? (await ctx.deviceModel.findByDeviceId(input.deviceId));
        await ctx.quotaService.ingestSnapshot({
          deviceId: device?.id,
          identity: snapshot.identity,
          provider: 'kimi-code',
          readings,
        });
      }
      return snapshot;
    }),

  // ── ingestion (desktop sampler → DB) ──────────────────────────────────────
  ingestSnapshot: quotaProcedure
    .input(
      z.object({
        configDir: z.string().nullable().optional(),
        deviceId: z.string().optional(),
        extraUsage: z
          .object({
            balanceCents: z.number(),
            currency: z.string(),
            monthlyChargeLimitCents: z.number(),
            monthlyChargeLimitEnabled: z.boolean(),
            monthlyUsedCents: z.number(),
            totalCents: z.number(),
          })
          .nullish(),
        identity: z.object({
          displayName: z.string().optional(),
          email: z.string().optional(),
          externalAccountId: z.string().optional(),
          organizationId: z.string().optional(),
          planTier: z.string().optional(),
          rateLimitTier: z.string().optional(),
        }),
        provider: providerSchema,
        readings: z.array(readingSchema),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // An unresolvable device only costs attribution, so keep the reading: a
      // raw gateway id would fail the uuid/foreign-key check and take the whole
      // ingest down with it, silently stranding the reading.
      const deviceRowId = await deviceRowIdOf(ctx, input.deviceId);
      const trimmedConfigDir = input.configDir?.trim() || null;

      return ctx.quotaService.ingestSnapshot({
        ...(input.configDir !== undefined && { configDir: trimmedConfigDir }),
        credentialRef: trimmedConfigDir
          ? { configDir: trimmedConfigDir, origin: 'config-dir' }
          : { origin: 'keychain' },
        deviceId: deviceRowId,
        extraUsage: input.extraUsage,
        identity: input.identity,
        provider: input.provider,
        readings: input.readings,
      });
    }),

  /**
   * One assistant turn's consumption (desktop client-mode runs report from the
   * renderer). Idempotent by message id — replays cannot double-count.
   */
  recordUsage: quotaProcedure
    .input(
      z.object({
        agentId: z.string().optional(),
        externalAccountId: z.string().optional(),
        messageId: z.string().optional(),
        model: z.string().optional(),
        occurredAt: z.number().optional(),
        operationId: z.string().optional(),
        provider: providerSchema,
        topicId: z.string().optional(),
        usage: z.object({
          cacheRead: z.number().optional(),
          cacheWrite1h: z.number().optional(),
          cacheWrite5m: z.number().optional(),
          input: z.number().optional(),
          output: z.number().optional(),
          reasoning: z.number().optional(),
        }),
      }),
    )
    .mutation(async ({ ctx, input }) => ctx.quotaService.recordUsage(input)),

  // ── accounts ────────────────────────────────────────────────────────────
  createAccount: quotaProcedure
    .input(
      z.object({
        credentialMode: z.enum(['referenced', 'managed']).default('referenced'),
        label: z.string().optional(),
        provider: providerSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => ctx.accountModel.create(input)),

  deleteAccount: quotaProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const account = await ctx.accountModel.findById(input.id);
      if (!account) throw new TRPCError({ code: 'NOT_FOUND', message: 'Account not found' });
      // A shared account is someone's subscription: only they or a workspace admin remove it.
      assertWorkspaceRowManageable(ctx, account.userId, 'account', { allowAdmin: true });
      // Deleting the row alone would leave the login LobeHub keeps on it valid at OpenAI.
      if (!account.workspaceId && account.provider === 'codex') {
        const hostedLogin = new CodexHostedLoginService(ctx.serverDB, ctx.userId);
        if (await hostedLogin.isKeptOn(account.id)) await hostedLogin.signOut();
      }
      return ctx.accountModel.delete(input.id);
    }),

  listAccounts: quotaProcedure.query(async ({ ctx }) => ctx.accountModel.list()),

  updateAccount: quotaProcedure
    .input(
      z.object({
        id: z.string(),
        value: z.object({
          enabled: z.boolean().optional(),
          label: z.string().optional(),
          visibility: z.enum(['private', 'public']).optional(),
        }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { visibility, ...patch } = input.value;
      if (visibility && !(await ctx.accountModel.setVisibility(input.id, visibility)))
        // Personal accounts carry no visibility, and only the creator may change it.
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the member who added this account can change its visibility',
        });
      if (Object.keys(patch).length > 0) await ctx.accountModel.update(input.id, patch);
    }),

  // ── bindings (agent ↔ account, incl. UI switch) ──────────────────────────
  bindAccount: quotaProcedure
    .input(
      z.object({
        accountId: z.string(),
        agentId: z.string(),
        priority: z.number().optional(),
        role: z.enum(['pinned', 'pool', 'disabled']).optional(),
        weight: z.number().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await requireVisibleAccount(ctx, input.accountId);
      return ctx.bindingModel.upsert(input);
    }),

  listBindings: quotaProcedure
    .input(z.object({ agentId: z.string() }))
    .query(async ({ ctx, input }) => ctx.bindingModel.listByAgent(input.agentId)),

  /** UI "switch account": pin one account for an agent, demoting any prior pin. */
  switchAccount: quotaProcedure
    .input(z.object({ accountId: z.string(), agentId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await requireVisibleAccount(ctx, input.accountId);
      return ctx.bindingModel.pin(input.agentId, input.accountId);
    }),

  unbindAccount: quotaProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => ctx.bindingModel.remove(input.id)),

  // ── per-device account choice (a login only exists on its machine) ───────
  /** The account an agent uses on one device; `accountId: null` = Auto there. */
  getDeviceAccount: quotaProcedure
    .input(z.object({ agentId: z.string(), deviceId: z.string() }))
    .query(async ({ ctx, input }): Promise<QuotaDeviceAccount> => {
      const deviceRowId = await deviceRowIdOf(ctx, input.deviceId);
      return {
        accountId: deviceRowId
          ? await ctx.quotaService.getDeviceAccount(input.agentId, deviceRowId)
          : null,
      };
    }),

  /** Pin an account for an agent on one device, or return it to Auto (`accountId: null`). */
  setDeviceAccount: quotaProcedure
    .input(
      z.object({ accountId: z.string().nullable(), agentId: z.string(), deviceId: z.string() }),
    )
    .mutation(async ({ ctx, input }) => {
      const deviceRowId = await requireDeviceRowId(ctx, input.deviceId);
      if (input.accountId) await requireVisibleAccount(ctx, input.accountId);
      try {
        await ctx.quotaService.setDeviceAccount(input.agentId, deviceRowId, input.accountId);
      } catch (error) {
        if (error instanceof AccountNotSignedInOnDeviceError)
          throw new TRPCError({
            cause: error,
            code: 'PRECONDITION_FAILED',
            message: error.message,
          });
        throw error;
      }
    }),

  /** A device reports every login it holds for a provider; the rest are forgotten there. */
  syncDeviceLogins: quotaProcedure
    .input(
      z.object({
        deviceId: z.string(),
        externalAccountIds: z.array(z.string()),
        provider: providerSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const deviceRowId = await requireDeviceRowId(ctx, input.deviceId);
      await ctx.quotaService.syncDeviceLogins(
        deviceRowId,
        input.provider,
        input.externalAccountIds,
      );
    }),

  // ── quota read (QuotaMenu read model) ────────────────────────────────────
  /**
   * Resolve a read-only quota account handle for a provider via direct account
   * visibility or an operable device / accessible agent, without exposing
   * private accounts in `listAccounts` or granting account control.
   */
  resolveReadableAccount: quotaProcedure
    .input(
      z.object({
        agentId: z.string().optional(),
        deviceId: z.string().optional(),
        externalAccountId: z.string().optional(),
        provider: providerSchema,
      }),
    )
    .query(async ({ ctx, input }) =>
      ctx.quotaService.resolveReadableAccount({
        ...input,
        workspaceRole: workspaceRoleOf(ctx),
      }),
    ),

  getWindows: quotaProcedure
    .input(
      z.object({
        accountId: z.string(),
        agentId: z.string().optional(),
        deviceId: z.string().optional(),
        limit: z.number().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await requireReadableAccount(ctx, input);
      return ctx.windowModel.listByAccount(input.accountId, input.limit);
    }),

  /**
   * Display read model: the newest reading per limit bucket. Prefer this over
   * `getWindows` for anything user-facing — windows are keyed by `resets_at`,
   * so limits the provider reports without one never make it into that table.
   */
  getLatestReadings: quotaProcedure
    .input(
      z.object({
        accountId: z.string(),
        agentId: z.string().optional(),
        deviceId: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await requireReadableAccount(ctx, input);
      return ctx.quotaService.listLatestReadings(input.accountId);
    }),

  /**
   * Full reading time series (oldest first) for the usage calendar's daily
   * burn heat and per-window burn-down curve.
   */
  listSnapshots: quotaProcedure
    .input(
      z.object({
        accountId: z.string(),
        agentId: z.string().optional(),
        deviceId: z.string().optional(),
        sinceDays: z.number().min(1).max(90).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await requireReadableAccount(ctx, input);
      return ctx.quotaService.listSnapshotSeries(
        input.accountId,
        new Date(Date.now() - (input.sinceDays ?? 42) * 24 * 60 * 60 * 1000),
      );
    }),

  /**
   * Per-turn token + cost spend (oldest first) for the usage calendar. Kept
   * separate from `listSnapshots`: utilization is the provider's authority on
   * "how much quota is left", the ledger is ours on "what it was spent on".
   */
  listUsageTurns: quotaProcedure
    .input(
      z.object({
        accountId: z.string(),
        agentId: z.string().optional(),
        deviceId: z.string().optional(),
        sinceDays: z.number().min(1).max(90).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await requireReadableAccount(ctx, input);
      return ctx.quotaService.listUsageTurns(
        input.accountId,
        new Date(Date.now() - (input.sinceDays ?? 42) * 24 * 60 * 60 * 1000),
      );
    }),

  /** Agent runs in flight on an account — who is spending it right now. */
  listActiveRuns: quotaProcedure
    .input(z.object({ accountId: z.string() }))
    .query(async ({ ctx, input }) => {
      await requireVisibleAccount(ctx, input.accountId);
      return ctx.quotaService.listActiveRuns(input.accountId);
    }),

  // ── load balancing ───────────────────────────────────────────────────────
  resolveAccountLoads: quotaProcedure
    .input(z.object({ accountIds: z.array(z.string()) }))
    .query(async ({ ctx, input }) => ctx.quotaService.resolveAccountLoads(input.accountIds)),

  /**
   * Whether an agent would find quota on the device it runs on, judged on the
   * accounts a run there is routed to (its device pick, a legacy pin, or the
   * pool's candidates). Presence reads this instead of judging the whole pool,
   * which reads "idle" while a device pin is spent.
   */
  resolveAgentAvailability: quotaProcedure
    .input(
      z.object({
        agentId: z.string(),
        /** Gateway id of the device the agent runs on; omitted for a run without one. */
        deviceId: z.string().optional(),
        modelScope: z.string().optional(),
        provider: providerSchema.optional(),
      }),
    )
    .query(async ({ ctx, input }): Promise<QuotaAgentAvailability> =>
      ctx.quotaService.resolveAgentAvailability(input.agentId, {
        deviceId: await deviceRowIdOf(ctx, input.deviceId),
        modelScope: input.modelScope,
        provider: input.provider,
      }),
    ),

  selectAccountForAgent: quotaProcedure
    .input(
      z.object({
        agentId: z.string(),
        /** Gateway id of the device the run spawns on. */
        deviceId: z.string().optional(),
        modelScope: z.string().optional(),
        provider: z.string().optional(),
        runnableExternalAccountIds: z.array(z.string()).optional(),
      }),
    )
    .query(async ({ ctx, input }) =>
      ctx.quotaService.selectForAgent(input.agentId, {
        deviceId: await deviceRowIdOf(ctx, input.deviceId),
        modelScope: input.modelScope,
        provider: input.provider,
        runnableExternalAccountIds: input.runnableExternalAccountIds,
      }),
    ),
});

export type AgentQuotaRouter = typeof agentQuotaRouter;
