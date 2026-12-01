import type { DevicePoolListItem, DevicePoolMemberView, DevicePoolStatus } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import {
  cloudWorkspaceAuth,
  requireWorkspaceRoleWhenScoped,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { AgentDevicePoolModel } from '@/database/models/agentDevicePool';
import { DeviceModel } from '@/database/models/device';
import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { AgentDevicePoolService } from '@/server/services/agentDevicePool';
import { resolveDeviceRowId } from '@/server/services/agentQuota/resolveDeviceRowId';

/**
 * Device pools of the caller's scope. A workspace pool is shared by every
 * member: members read it and bind agents to it, only workspace admins
 * (owners included) change it. A personal pool is its owner's. Clients name
 * devices by their gateway id; the pool stores the device row.
 */
const devicePoolProcedure = authedProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const workspaceId = ctx.workspaceId ?? undefined;
  return opts.next({
    ctx: {
      deviceModel: new DeviceModel(ctx.serverDB, ctx.userId, workspaceId),
      poolModel: new AgentDevicePoolModel(ctx.serverDB, ctx.userId, workspaceId),
      poolService: new AgentDevicePoolService(ctx.serverDB, ctx.userId, workspaceId),
    },
  });
});

const devicePoolAdminProcedure = devicePoolProcedure
  .use(cloudWorkspaceAuth)
  .use(requireWorkspaceRoleWhenScoped('admin'));

const poolNameSchema = z.string().trim().min(1).max(255);

const requireFound = <T>(row: T | null | undefined, message = 'Device pool not found'): T => {
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message });
  return row;
};

/** `devices.id` of a device the client names by its gateway id. */
const deviceRowIdOf = async (
  ctx: { deviceModel: DeviceModel; workspaceId?: string | null },
  gatewayDeviceId: string,
) =>
  requireFound(
    await resolveDeviceRowId(ctx.deviceModel, ctx.workspaceId, gatewayDeviceId),
    'Device not found',
  );

export const devicePoolRouter = router({
  /**
   * The scope's pools, each with the members the caller may dispatch to and
   * the agents bound to it.
   */
  list: devicePoolProcedure.query(async ({ ctx }): Promise<DevicePoolListItem[]> => {
    const pools = await ctx.poolModel.list();
    if (pools.length === 0) return [];
    const [bindings, devices] = await Promise.all([
      ctx.poolModel.listBindings(pools.map((pool) => pool.id)),
      ctx.workspaceId ? ctx.deviceModel.queryWorkspaceDevices() : ctx.deviceModel.queryPersonal(),
    ]);
    const deviceByRowId = new Map(devices.map((device) => [device.id, device]));
    return pools.map(({ members, ...pool }) => ({
      ...pool,
      bindings: bindings[pool.id] ?? { agents: [], hiddenCount: 0 },
      members: members.flatMap((member): DevicePoolMemberView[] => {
        const device = deviceByRowId.get(member.deviceId);
        if (!device) return [];
        return [
          {
            ...member,
            gatewayDeviceId: device.deviceId,
            name: device.friendlyName || device.hostname || device.deviceId,
            platform: device.platform,
          },
        ];
      }),
    }));
  }),

  /** A pool's devices in scheduling order, with presence, load and what is next. */
  getStatus: devicePoolProcedure
    .input(z.object({ poolId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<DevicePoolStatus> =>
      requireFound(await ctx.poolService.getStatus(input.poolId)),
    ),

  create: devicePoolAdminProcedure
    .input(
      z.object({
        description: z.string().trim().max(1000).nullish(),
        name: poolNameSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => ctx.poolModel.create(input)),

  update: devicePoolAdminProcedure
    .input(
      z.object({
        description: z.string().trim().max(1000).nullish(),
        id: z.string().uuid(),
        name: poolNameSchema.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...value } = input;
      return requireFound(await ctx.poolModel.update(id, value));
    }),

  delete: devicePoolAdminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      requireFound(await ctx.poolModel.delete(input.id));
    }),

  /** Add a device to a pool, or change its priority / paused state. */
  setMember: devicePoolAdminProcedure
    .input(
      z.object({
        deviceId: z.string().min(1),
        paused: z.boolean().optional(),
        poolId: z.string().uuid(),
        priority: z.number().int().min(0).max(10_000).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { deviceId, poolId, ...value } = input;
      return requireFound(
        await ctx.poolModel.setMember(poolId, await deviceRowIdOf(ctx, deviceId), value),
        // The model refuses a pool or device outside the scope, and a private
        // device for a workspace pool.
        'Device pool or shared device not found',
      );
    }),

  /** Set a pool's priority order: the devices named take priorities 0, 1, 2… in order. */
  reorderMembers: devicePoolAdminProcedure
    .input(z.object({ deviceIds: z.array(z.string().min(1)).max(500), poolId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const rowIds = (
        await Promise.all(
          input.deviceIds.map((id) => resolveDeviceRowId(ctx.deviceModel, ctx.workspaceId, id)),
        )
      ).filter((id): id is string => !!id);
      return requireFound(await ctx.poolModel.reorderMembers(input.poolId, rowIds));
    }),

  removeMember: devicePoolAdminProcedure
    .input(z.object({ deviceId: z.string().min(1), poolId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const rowId = await resolveDeviceRowId(ctx.deviceModel, ctx.workspaceId, input.deviceId);
      if (rowId) await ctx.poolModel.removeMember(input.poolId, rowId);
    }),
});

export type DevicePoolRouter = typeof devicePoolRouter;
