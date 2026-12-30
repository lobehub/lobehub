import { isHiddenBrainDevice, isManagedCloudDevice } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { managedDeviceProvider } from '@/business/server/managedDevice';
import { type WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AgentOperationModel } from '@/database/models/agentOperation';
import {
  type DeviceModel,
  ManagedDeviceRegistrationConflictError,
  WorkspaceDevicePrivateConflictError,
} from '@/database/models/device';
import { DeviceExecGrantModel, resolveExecCallerContext } from '@/database/models/deviceExecGrant';

import {
  canEditWorkspaceDevice,
  canOperateWorkspaceDevice,
  HIDDEN_BRAIN_OPERABLE_REFUSAL,
} from '../deviceWorkspaceGuard';

/**
 * Identity sources a client may claim for itself. The managed cloud device
 * source is written only by the server that creates such a device.
 */
export const clientIdentitySourceSchema = z.enum(['machine-id', 'fallback']);

/** Check an identity source a device reported over RPC (share flow). */
export const parseReportedIdentitySource = (value: unknown) => {
  const parsed = clientIdentitySourceSchema.safeParse(value);
  if (!parsed.success) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'Device reported an identity source it may not claim.',
    });
  }
  return parsed.data;
};

/**
 * Refuse a client action on a managed cloud device's row with CONFLICT. The
 * platform owns that row, so a client cannot share or overwrite it.
 */
export const assertNotManagedDevice = (
  device: { identitySource: string | null },
  message: string,
) => {
  if (isManagedCloudDevice(device)) throw new TRPCError({ code: 'CONFLICT', message });
};

/**
 * The tRPC error for a failed device registration: CONFLICT for the
 * `DeviceModel` registration conflicts, the error itself for anything else.
 */
export const toRegistrationError = (error: unknown) =>
  error instanceof WorkspaceDevicePrivateConflictError ||
  error instanceof ManagedDeviceRegistrationConflictError
    ? new TRPCError({ code: 'CONFLICT', message: error.message })
    : error;

/**
 * A workspace device's user-editable fields (rename, working dirs, remove) may
 * be modified by:
 *   1. any workspace owner — managing shared infra is an owner privilege, OR
 *   2. the workspace member who originally enrolled the device (`devices.userId`
 *      stores the first enroller for workspace rows, never overwritten on
 *      re-enroll — see `DeviceModel.registerWorkspaceDevice`).
 *
 * Members can therefore self-serve their own machines without touching anyone
 * else's enrollment, while shared cleanup remains an owner action.
 */
/**
 * Gate an action that operates the machine itself — browsing folders, a
 * terminal, exposing a port, updating its app. A public workspace device is
 * shared infra every member works on, so any member may operate it; a private
 * one stays limited to the enrolling member or a workspace owner.
 */
export { HIDDEN_BRAIN_OPERABLE_REFUSAL };

/**
 * Refuse any direct device route (including read-only file/git/info queries and
 * registration edits) that targets a hidden coding-plan Brain node.
 */
export const assertDeviceNotHiddenBrain = async (
  ctx: {
    deviceModel: DeviceModel;
    workspaceId?: string;
  },
  deviceId: string,
): Promise<void> => {
  const row = ctx.workspaceId
    ? await ctx.deviceModel.findWorkspaceDeviceById?.(deviceId)
    : await ctx.deviceModel.findPersonalByDeviceId?.(deviceId);
  if (row && isHiddenBrainDevice(row)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: HIDDEN_BRAIN_OPERABLE_REFUSAL });
  }
};

export const assertDeviceOperable = async (
  ctx: {
    deviceModel: DeviceModel;
    prefetchedPersonalDevice?: {
      deviceId: string;
      row: Awaited<ReturnType<DeviceModel['findPersonalByDeviceId']>>;
    };
    userId: string;
    workspaceId?: string;
    workspaceRole?: WorkspaceRole;
  },
  deviceId: string,
  action: string,
) => {
  if (!ctx.workspaceId) {
    const personal =
      ctx.prefetchedPersonalDevice?.deviceId === deviceId
        ? ctx.prefetchedPersonalDevice.row
        : await ctx.deviceModel.findPersonalByDeviceId?.(deviceId);
    if (personal && isHiddenBrainDevice(personal)) {
      throw new TRPCError({ code: 'FORBIDDEN', message: HIDDEN_BRAIN_OPERABLE_REFUSAL });
    }
    return personal;
  }

  const row = await ctx.deviceModel.findWorkspaceDeviceById(deviceId);
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Workspace device not found.' });
  if (isHiddenBrainDevice(row)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: HIDDEN_BRAIN_OPERABLE_REFUSAL });
  }
  if (!canOperateWorkspaceDevice(ctx.workspaceRole, ctx.userId, row)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message:
        row.visibility === 'public'
          ? `Workspace viewers cannot ${action} on this device.`
          : `Only the enrolling member can ${action} on this private device.`,
    });
  }
  if (isManagedCloudDevice(row) && managedDeviceProvider.assertMemberAccess) {
    try {
      await managedDeviceProvider.assertMemberAccess(
        { userId: ctx.userId, workspaceId: ctx.workspaceId },
        deviceId,
      );
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      throw new TRPCError({
        cause: error,
        code: 'FORBIDDEN',
        message: error instanceof Error ? error.message : 'Cloud device access denied.',
      });
    }
  }
  return row;
};

/** The one refusal a caller can lift: by asking a manager of the device for an exec grant. */
export class DeviceExecNeedsApproval extends TRPCError {
  constructor() {
    super({
      code: 'FORBIDDEN',
      message:
        'Running commands on this device needs approval. Ask the device owner or a workspace owner to run `lh device grant`.',
    });
  }
}

/** The agent run behind the call, when its own signed token made it. */
export const operationIdOf = async (ctx: {
  oidcAuth?: unknown;
  serverDB: ConstructorParameters<typeof DeviceExecGrantModel>[0];
  userId: string;
  workspaceId?: string;
}): Promise<string | undefined> => {
  const auth = ctx.oidcAuth as
    | {
        device_exec_operation_id?: unknown;
        device_exec_workspace_id?: unknown;
        operation_id?: unknown;
        purpose?: unknown;
        sub?: unknown;
      }
    | undefined;
  if (auth?.purpose === 'cli-sandbox') {
    const claim = auth.device_exec_operation_id;
    // Legacy sandbox tokens are ordinary user-scoped credentials.
    if (claim === undefined && auth.device_exec_workspace_id === undefined) return undefined;
    const denied = () =>
      new TRPCError({
        code: 'FORBIDDEN',
        message: 'The operation is not active in the caller scope.',
      });
    if (
      typeof claim !== 'string' ||
      !claim ||
      auth.sub !== ctx.userId ||
      auth.device_exec_workspace_id !== (ctx.workspaceId ?? 'personal')
    )
      throw denied();

    // The source sandbox token lives longer than the operation. Recheck the
    // durable owner, workspace and active run on every grant/approval call;
    // otherwise stale or cross-workspace source tokens could reuse a run grant.
    const operation = await new AgentOperationModel(
      ctx.serverDB,
      ctx.userId,
      ctx.workspaceId,
    ).findOwnOperationById(claim);
    if (
      !operation ||
      operation.userId !== ctx.userId ||
      operation.workspaceId !== (ctx.workspaceId ?? null) ||
      operation.status !== 'running' ||
      operation.metadata?.agentShareVisitor
    )
      throw denied();
    return claim;
  }
  const claim = auth?.operation_id;
  return typeof claim === 'string' && claim ? claim : undefined;
};

/**
 * Gate running commands on a workspace device. Operating a device is open to
 * every member of a public one, but a command runs with the machine's own
 * privileges, so it needs more: the device's managers (its enroller, a
 * workspace owner) may always exec, anyone else needs an active grant from
 * `device_exec_grants` whose scope covers this caller (and run, when from one).
 * Callers must already have passed `assertDeviceOperable`.
 *
 * Pass `{ consume: true }` when actually executing or minting a token, so a
 * `once` grant is atomically spent and flagged `singleUse: true`. Read-only
 * checks (like `isDeviceExecAllowed`) omit it and never spend a `once` grant.
 */
export const assertDeviceExecAllowed = async (
  ctx: {
    deviceModel: DeviceModel;
    oidcAuth?: unknown;
    serverDB: ConstructorParameters<typeof DeviceExecGrantModel>[0];
    userId: string;
    workspaceId?: string;
    workspaceRole?: WorkspaceRole;
  },
  deviceId: string,
  options?: {
    /** A row checked in this invocation, never one kept from an earlier call. */
    checked?: Awaited<ReturnType<typeof assertDeviceOperable>>;
    consume?: boolean;
  },
): Promise<{ grantId?: string; singleUse?: boolean }> => {
  if (!ctx.workspaceId) return {};

  const checked = options?.checked;
  const row =
    checked?.deviceId === deviceId && checked.workspaceId === ctx.workspaceId
      ? checked
      : await ctx.deviceModel.findWorkspaceDeviceById(deviceId);
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Workspace device not found.' });
  const operationId = await operationIdOf(ctx);
  const isImplicitExecManager =
    row.visibility === 'private'
      ? row.userId === ctx.userId
      : canEditWorkspaceDevice(ctx.workspaceRole, ctx.userId, row.userId, row);
  if (isImplicitExecManager) return {};

  const grants = new DeviceExecGrantModel(ctx.serverDB, ctx.workspaceId);
  const callerContext = await resolveExecCallerContext(ctx.serverDB, {
    operationId,
    userId: ctx.userId,
  });

  if (options?.consume) {
    const acquired = await grants.acquireActive(deviceId, ctx.userId, callerContext);
    if (!acquired) {
      throw new DeviceExecNeedsApproval();
    }
    return { grantId: acquired.grant.id, singleUse: acquired.singleUse };
  }

  const grant = await grants.findActive(deviceId, ctx.userId, callerContext);
  if (!grant) {
    throw new DeviceExecNeedsApproval();
  }
  return { grantId: grant.id, singleUse: grant.scope === 'once' };
};

/**
 * Whether the caller may run commands on the device, for a client that shows an
 * action only to those who can take it. Read-only: never consumes a `once` grant.
 */
export const isDeviceExecAllowed = async (
  ctx: Parameters<typeof assertDeviceExecAllowed>[0],
  deviceId: string,
): Promise<boolean> => {
  try {
    await assertDeviceExecAllowed(ctx, deviceId, { consume: false });
    return true;
  } catch (error) {
    if (error instanceof TRPCError && error.code === 'FORBIDDEN') return false;
    throw error;
  }
};
