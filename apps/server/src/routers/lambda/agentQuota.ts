import {
  ACCOUNT_POOL_PROVIDERS,
  type AccountPoolListItem,
  type AccountPoolStatus,
  type QuotaAgentAvailability,
  type QuotaDeviceAccount,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import {
  cloudWorkspaceAuth,
  requireWorkspaceRoleWhenScoped,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { AgentAccountPoolModel } from '@/database/models/agentAccountPool';
import {
  AgentAccountBindingModel,
  AgentProviderAccountModel,
  AgentQuotaWindowModel,
} from '@/database/models/agentQuota';
import { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase } from '@/database/type';
import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { AccountNotSignedInOnDeviceError, AgentQuotaService } from '@/server/services/agentQuota';
import { AgentAccountPoolService } from '@/server/services/agentQuota/accountPool';
import { getAccountPoolFeatures } from '@/server/services/agentQuota/poolFeatures';
import { resolveDeviceRowId } from '@/server/services/agentQuota/resolveDeviceRowId';
import { deviceGateway } from '@/server/services/deviceGateway';

import { assertWorkspaceDeviceVisible } from './deviceWorkspaceGuard';

const quotaProcedure = authedProcedure.use(serverDatabase).use(async (opts) => {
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

/**
 * Account pools are shared workspace capacity: every member reads them and
 * binds agents to them, only workspace admins (owners included) change them.
 * Personal-scope pools are their owner's.
 */
const poolAdminProcedure = quotaProcedure
  .use(cloudWorkspaceAuth)
  .use(requireWorkspaceRoleWhenScoped('admin'))
  .use(async ({ ctx, next }) => {
    await requirePoolsEnabled(ctx);
    return next();
  });

/** Pools are a gated feature: a scope without it gets no pool data and cannot change any. */
const requirePoolsEnabled = async (ctx: { userId: string; workspaceId?: string | null }) => {
  const features = await getAccountPoolFeatures(ctx.userId, ctx.workspaceId);
  if (!features.enabled)
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Account pools are not enabled' });
  return features;
};

const poolNameSchema = z.string().trim().min(1).max(255);

/** Built per call: only the pool procedures need them. */
const poolModelOf = (ctx: {
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
}) => new AgentAccountPoolModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);

const requirePool = <T>(row: T | null | undefined, message = 'Account pool not found'): T => {
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message });
  return row;
};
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
 * Refuse an account id the caller cannot see. Readings, windows, spend and
 * runs carry no visibility of their own — they inherit the account's — so
 * every procedure taking an id checks it here, or a private account would
 * stay readable (and bindable) by anyone who learned its id while it was public.
 */
const requireVisibleAccount = async (
  ctx: { accountModel: AgentProviderAccountModel },
  accountId: string,
): Promise<void> => {
  if (!(await ctx.accountModel.findById(accountId)))
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Account not found' });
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
    .use(cloudWorkspaceAuth)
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
    .use(cloudWorkspaceAuth)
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

      return ctx.quotaService.ingestSnapshot({
        credentialRef: { origin: 'keychain' },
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
    .mutation(async ({ ctx, input }) => ctx.accountModel.delete(input.id)),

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
  getWindows: quotaProcedure
    .input(z.object({ accountId: z.string(), limit: z.number().optional() }))
    .query(async ({ ctx, input }) => {
      await requireVisibleAccount(ctx, input.accountId);
      return ctx.windowModel.listByAccount(input.accountId, input.limit);
    }),

  /**
   * Display read model: the newest reading per limit bucket. Prefer this over
   * `getWindows` for anything user-facing — windows are keyed by `resets_at`,
   * so limits the provider reports without one never make it into that table.
   */
  getLatestReadings: quotaProcedure
    .input(z.object({ accountId: z.string() }))
    .query(async ({ ctx, input }) => {
      await requireVisibleAccount(ctx, input.accountId);
      return ctx.quotaService.listLatestReadings(input.accountId);
    }),

  /**
   * Full reading time series (oldest first) for the usage calendar's daily
   * burn heat and per-window burn-down curve.
   */
  listSnapshots: quotaProcedure
    .input(z.object({ accountId: z.string(), sinceDays: z.number().min(1).max(90).optional() }))
    .query(async ({ ctx, input }) => {
      await requireVisibleAccount(ctx, input.accountId);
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
    .input(z.object({ accountId: z.string(), sinceDays: z.number().min(1).max(90).optional() }))
    .query(async ({ ctx, input }) => {
      await requireVisibleAccount(ctx, input.accountId);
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

  // ── Account pools ──────────────────────────────────────────────────────────

  /** The scope's pools, each with its members and the agents bound to it. */
  listPools: quotaProcedure.query(async ({ ctx }): Promise<AccountPoolListItem[]> => {
    // A scope without pools sees none, so a stale client has nothing to show.
    if (!(await getAccountPoolFeatures(ctx.userId, ctx.workspaceId)).enabled) return [];
    const model = poolModelOf(ctx);
    const pools = await model.list();
    const bindings = await model.listBindings(pools.map((pool) => pool.id));
    return pools.map((pool) => ({
      ...pool,
      bindings: bindings[pool.id] ?? { agents: [], hiddenCount: 0 },
    }));
  }),

  /** A pool's accounts in scheduling order, where each is signed in and what is next. */
  /** Account pool features open to the caller's scope. */
  getPoolFeatures: quotaProcedure.query(async ({ ctx }) =>
    getAccountPoolFeatures(ctx.userId, ctx.workspaceId),
  ),

  getPoolStatus: quotaProcedure
    .input(z.object({ modelScope: z.string().optional(), poolId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<AccountPoolStatus> => {
      await requirePoolsEnabled(ctx);
      return requirePool(
        await new AgentAccountPoolService(
          ctx.serverDB,
          ctx.userId,
          ctx.workspaceId ?? undefined,
        ).getStatus(input.poolId, { modelScope: input.modelScope }),
      );
    }),

  createPool: poolAdminProcedure
    .input(
      z.object({
        description: z.string().max(2000).nullish(),
        name: poolNameSchema,
        provider: z.enum(ACCOUNT_POOL_PROVIDERS).default('claude-code'),
      }),
    )
    .mutation(async ({ ctx, input }) => poolModelOf(ctx).create(input)),

  updatePool: poolAdminProcedure
    .input(
      z.object({
        description: z.string().max(2000).nullish(),
        id: z.string().uuid(),
        name: poolNameSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...value } = input;
      return requirePool(await poolModelOf(ctx).update(id, value));
    }),

  deletePool: poolAdminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      requirePool(await poolModelOf(ctx).delete(input.id));
    }),

  /** Add an account to a pool, or change its priority / paused state. */
  setPoolMember: poolAdminProcedure
    .input(
      z.object({
        accountId: z.string().uuid(),
        paused: z.boolean().optional(),
        poolId: z.string().uuid(),
        priority: z.number().int().min(0).max(1000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { accountId, poolId, ...value } = input;
      return requirePool(
        await poolModelOf(ctx).setMember(poolId, accountId, value),
        // The model refuses a pool or account outside the scope, a private
        // account, or one of another provider, without saying which.
        'Account pool or shared account not found',
      );
    }),

  /** Set a pool's priority order: the accounts named take priorities 0, 1, 2… in order. */
  reorderPoolMembers: poolAdminProcedure
    .input(
      z.object({
        accountIds: z.array(z.string().uuid()).max(1000),
        poolId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { reorder } = await requirePoolsEnabled(ctx);
      if (!reorder)
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Pool reordering is not enabled' });
      return requirePool(await poolModelOf(ctx).reorderMembers(input.poolId, input.accountIds));
    }),

  removePoolMember: poolAdminProcedure
    .input(z.object({ accountId: z.string().uuid(), poolId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await poolModelOf(ctx).removeMember(input.poolId, input.accountId);
    }),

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
