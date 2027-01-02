import { createHash } from 'node:crypto';

import type { DeviceAccessAction, DeviceDispatchContext, DeviceOwnerType } from '@lobechat/types';
import { isHiddenBrainDevice } from '@lobechat/types';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';

import type { WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import { DeviceExecGrantModel } from '@/database/models/deviceExecGrant';
import {
  DeviceWorkspaceBindingModel,
  resolveDeviceOwner,
} from '@/database/models/deviceWorkspaceBinding';
import type { DeviceItem, DeviceWorkspaceBindingItem } from '@/database/schemas';
import { devices, deviceWorkspaceBindings, workspaceMembers } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  canEditWorkspaceDevice,
  HIDDEN_BRAIN_OPERABLE_REFUSAL,
} from '@/server/routers/lambda/deviceWorkspaceGuard';
import { isPathWithinRoot } from '@/server/services/deviceGateway/paths';

export interface VisibleDeviceEntry {
  binding: DeviceWorkspaceBindingItem | null;
  device: DeviceItem;
  owner: { ownerId: string; ownerType: DeviceOwnerType };
}

export interface ListVisibleDevicesParams {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

export interface ResolveCallableDeviceParams {
  action: DeviceAccessAction;
  agentId?: string;
  channelId?: string;
  /** When true on `action: 'exec'`, atomically consumes a single-use `once` grant. */
  consumeExecGrant?: boolean;
  db: LobeChatDatabase;
  now?: Date;
  operationId?: string;
  /** Canonical `devices.device_id` OR historical `device_workspace_bindings.legacy_device_id`. */
  rawDeviceId: string;
  userId: string;
  /** Target working directory to validate against the canonical device's `workingDirs` / `defaultCwd`. */
  workingDirectory?: string;
  workspaceId?: string;
  workspaceRole?: WorkspaceRole;
}

export type DeviceAccessDenialCode =
  | 'DIRECTORY_NOT_ALLOWED'
  | 'EXEC_GRANT_REQUIRED'
  | 'FORBIDDEN'
  | 'HIDDEN_BRAIN'
  | 'NOT_FOUND'
  | 'WORKSPACE_OWNED_ISOLATED';

export type DeviceAccessDecision =
  | {
      allowed: true;
      binding: DeviceWorkspaceBindingItem | null;
      device: DeviceItem;
      dispatchContext: DeviceDispatchContext;
      grantRevision: string;
      matchedExecGrantId?: string;
      owner: { ownerId: string; ownerType: DeviceOwnerType };
      routingTargets: {
        canonicalDeviceId: string;
        legacyDeviceId: string | null;
      };
      singleUseExecGrant?: boolean;
    }
  | {
      allowed: false;
      code: DeviceAccessDenialCode;
      reason: string;
    };

export interface ResolveDirectExecDeviceParams {
  agentId?: string;
  channelId?: string;
  /** When true, atomically consumes a single-use `once` grant. */
  consumeExecGrant?: boolean;
  db: LobeChatDatabase;
  now?: Date;
  operationId?: string;
  /** Canonical `devices.device_id` OR historical `device_workspace_bindings.legacy_device_id`. */
  rawDeviceId: string;
  userId: string;
  workingDirectory?: string;
}

export type DirectExecDeviceDecision =
  | (Extract<DeviceAccessDecision, { allowed: true }> & {
      /** Owning/bound workspace when resolved via cross-workspace direct exec; undefined for personal devices. */
      resolvedWorkspaceId?: string;
    })
  | (Extract<DeviceAccessDecision, { allowed: false }> & {
      resolvedWorkspaceId?: string;
    });

const computeGrantRevision = (parts: Array<string | null | undefined>): string =>
  createHash('sha256')
    .update(parts.map((part) => part ?? '').join(':'))
    .digest('hex')
    .slice(0, 24);

const approvedRootsOfDevice = (
  device: Pick<DeviceItem, 'defaultCwd' | 'workingDirs'>,
): string[] => {
  const roots = (device.workingDirs ?? [])
    .flatMap((dir) => [dir.path, dir.git?.activeWorktree])
    .concat(device.defaultCwd ? [device.defaultCwd] : [])
    .filter((root): root is string => Boolean(root));
  return [...new Set(roots)];
};

const isDirectoryAllowed = (allowedRoots: string[], target?: string): boolean => {
  if (allowedRoots.length === 0) return true;
  if (!target) return true;
  return allowedRoots.some((root) => isPathWithinRoot(root, target));
};

/**
 * Single server-side authorization seam for resolving device visibility and
 * callability across personal and workspace scopes.
 *
 * Hides dual-ID migration (`devices.device_id` vs `legacy_device_id`),
 * ownership invariants (user-owned vs workspace-owned isolation), hidden Brain
 * lockdown, binding directory boundaries, and Layer 3 `device_exec_grants`
 * behind two operations: `listVisibleDevices` and `resolveCallableDevice`.
 */
export class DeviceAccessResolver {
  /**
   * List canonical devices visible to `userId` in personal scope (no
   * `workspaceId`) or workspace scope (`workspaceId` set).
   */
  listVisibleDevices = async (params: ListVisibleDevicesParams): Promise<VisibleDeviceEntry[]> => {
    const { db, userId, workspaceId } = params;

    if (!workspaceId) {
      const rows = await db
        .select()
        .from(devices)
        .where(
          and(
            isNull(devices.canonicalDeviceUuid),
            eq(devices.ownerType, 'user'),
            or(
              eq(devices.ownerId, userId),
              and(isNull(devices.ownerId), isNull(devices.workspaceId), eq(devices.userId, userId)),
            ),
          ),
        )
        .orderBy(desc(devices.lastSeenAt));

      return rows
        .filter((device) => !isHiddenBrainDevice(device))
        .map((device) => ({
          binding: null,
          device,
          owner: resolveDeviceOwner(device),
        }));
    }

    const bindingModel = new DeviceWorkspaceBindingModel(db);
    const boundRows = await bindingModel.listVisibleInWorkspace(workspaceId, userId);

    const results: VisibleDeviceEntry[] = [];
    const seenDeviceUuids = new Set<string>();
    const seenLegacyDeviceIds = new Set<string>();

    for (const { binding, device } of boundRows) {
      const owner = resolveDeviceOwner(device);
      // Defense in depth: workspace-owned devices may never surface outside their owning workspace.
      if (owner.ownerType === 'workspace' && owner.ownerId !== workspaceId) continue;

      seenDeviceUuids.add(device.id);
      seenLegacyDeviceIds.add(device.deviceId);
      if (binding.legacyDeviceId) seenLegacyDeviceIds.add(binding.legacyDeviceId);
      results.push({ binding, device, owner });
    }

    // Rollout fallback: include any unbackfilled legacy workspace rows that do
    // not yet have a binding history in this workspace.
    const legacyRows = await db
      .select()
      .from(devices)
      .where(
        and(
          eq(devices.workspaceId, workspaceId),
          isNull(devices.canonicalDeviceUuid),
          or(eq(devices.visibility, 'public'), eq(devices.userId, userId)),
        ),
      )
      .orderBy(desc(devices.lastSeenAt));

    for (const device of legacyRows) {
      if (isHiddenBrainDevice(device)) continue;
      if (seenDeviceUuids.has(device.id) || seenLegacyDeviceIds.has(device.deviceId)) continue;

      const hasBindingHistory = await this.hasBindingHistory(
        db,
        workspaceId,
        device.id,
        device.deviceId,
      );
      if (hasBindingHistory) continue;

      const owner = resolveDeviceOwner(device);
      if (owner.ownerType === 'workspace' && owner.ownerId !== workspaceId) continue;

      results.push({ binding: null, device, owner });
    }

    return results.sort((a, b) => {
      const aTime = a.device.lastSeenAt?.getTime() ?? 0;
      const bTime = b.device.lastSeenAt?.getTime() ?? 0;
      return bTime - aTime;
    });
  };

  /**
   * Resolve whether `userId` may perform `action` on `rawDeviceId` in the
   * requested scope, returning canonical/legacy routing targets and an explicit
   * `DeviceDispatchContext` carrying `allowedRoots` and `grantRevision`.
   */
  resolveCallableDevice = async (
    params: ResolveCallableDeviceParams,
  ): Promise<DeviceAccessDecision> => {
    const {
      action,
      agentId,
      channelId,
      consumeExecGrant = false,
      db,
      now = new Date(),
      operationId,
      rawDeviceId,
      userId,
      workingDirectory,
      workspaceId,
      workspaceRole,
    } = params;

    if (!workspaceId) {
      return this.resolvePersonalDevice({ db, rawDeviceId, userId });
    }

    const resolved = await this.resolveWorkspaceTarget(db, workspaceId, rawDeviceId);
    if (!resolved) {
      // Check if the caller is trying to reach a workspace-owned device belonging to another workspace.
      const foreign = await this.findForeignWorkspaceOwnedDevice(db, workspaceId, rawDeviceId);
      if (foreign) {
        return {
          allowed: false,
          code: 'WORKSPACE_OWNED_ISOLATED',
          reason: 'Workspace-owned devices cannot be accessed outside their owning workspace.',
        };
      }
      return {
        allowed: false,
        code: 'NOT_FOUND',
        reason: `Device "${rawDeviceId}" is not bound to this workspace.`,
      };
    }

    const { binding, device } = resolved;
    if (isHiddenBrainDevice(device)) {
      return {
        allowed: false,
        code: 'HIDDEN_BRAIN',
        reason: HIDDEN_BRAIN_OPERABLE_REFUSAL,
      };
    }

    const owner = resolveDeviceOwner(device);
    if (owner.ownerType === 'workspace' && owner.ownerId !== workspaceId) {
      return {
        allowed: false,
        code: 'WORKSPACE_OWNED_ISOLATED',
        reason: 'Workspace-owned devices cannot be accessed outside their owning workspace.',
      };
    }

    if (!workspaceRole) {
      return {
        allowed: false,
        code: 'FORBIDDEN',
        reason: 'Active workspace membership is required to access workspace devices.',
      };
    }

    const visibility = binding?.visibility ?? device.visibility;
    const grantedBy = binding?.grantedBy ?? device.userId;
    const isUserOwner = owner.ownerType === 'user' && owner.ownerId === userId;
    const isWorkspaceAdminOrOwner = workspaceRole === 'owner' || workspaceRole === 'admin';
    const isPrivateLifecycleManager =
      owner.ownerType === 'workspace'
        ? grantedBy === userId || isWorkspaceAdminOrOwner
        : isUserOwner || grantedBy === userId || workspaceRole === 'owner';
    const isManager =
      isUserOwner ||
      (visibility === 'private'
        ? isPrivateLifecycleManager
        : canEditWorkspaceDevice(workspaceRole, userId, grantedBy, {
            identitySource: device.identitySource,
            visibility,
          }));
    const canEnterPrivate = isUserOwner || grantedBy === userId;

    // Visibility & entry boundary for private devices:
    // - Workspace admins and owners retain visibility (`view`) and lifecycle
    //   management (`manage`, e.g. stop/delete/quota) on workspace-owned cloud
    //   devices (and workspace owners can unbind private user-owned shares).
    // - Execution / entry (`operate`, `run`, `exec`, `stream`) is NEVER granted
    //   implicitly to workspace admins or owners on another member's private device.
    if (visibility === 'private') {
      if (action === 'view' || action === 'manage') {
        if (!isPrivateLifecycleManager) {
          return {
            allowed: false,
            code: 'FORBIDDEN',
            reason: 'This device is private to its owner/enroller.',
          };
        }
      } else if (!canEnterPrivate) {
        return {
          allowed: false,
          code: 'FORBIDDEN',
          reason:
            'Private devices can only be entered by their owner or assigned user; workspace admins and owners can only view or manage lifecycle.',
        };
      }
    }

    // Action-specific policy evaluation.
    if (action === 'stream') {
      if (!isUserOwner) {
        return {
          allowed: false,
          code: 'FORBIDDEN',
          reason: 'Desktop stream access is restricted strictly to the device owner.',
        };
      }
    } else if (action === 'manage') {
      if (!isManager) {
        return {
          allowed: false,
          code: 'FORBIDDEN',
          reason:
            'Only the device owner, enrolling member, workspace owner, or workspace admin can manage this device.',
        };
      }
    } else if (
      (action === 'operate' || action === 'run') &&
      workspaceRole === 'viewer' &&
      !isManager
    ) {
      return {
        allowed: false,
        code: 'FORBIDDEN',
        reason: `Workspace viewers cannot ${action} on this device.`,
      };
    }

    // Directory boundary enforcement from the canonical device's registered workingDirs / defaultCwd.
    const deviceRoots = approvedRootsOfDevice(device);
    const allowedRoots = deviceRoots.length > 0 ? deviceRoots : undefined;
    if (!isDirectoryAllowed(deviceRoots, workingDirectory)) {
      return {
        allowed: false,
        code: 'DIRECTORY_NOT_ALLOWED',
        reason: `Working directory "${workingDirectory}" is outside the registered working directories for this device.`,
      };
    }

    // Layer 3 exec approval check for non-managers (private devices never grant
    // implicit exec rights to workspace admins or owners).
    let matchedExecGrantId: string | undefined;
    let singleUseExecGrant: boolean | undefined;
    const hasImplicitExec = visibility === 'private' ? canEnterPrivate : isManager;
    if (action === 'exec' && !hasImplicitExec) {
      if (workspaceRole === 'viewer') {
        return {
          allowed: false,
          code: 'FORBIDDEN',
          reason: 'Workspace viewers cannot execute commands on workspace devices.',
        };
      }

      const grantModel = new DeviceExecGrantModel(db, workspaceId);
      const callerContext = { agentId, channelId, operationId };
      if (consumeExecGrant) {
        const acquired = await grantModel.acquireActiveForDevice({
          context: callerContext,
          deviceId: device.deviceId,
          deviceUuid: device.id,
          granteeId: userId,
          legacyDeviceId: binding?.legacyDeviceId,
          now,
        });
        if (!acquired) {
          return {
            allowed: false,
            code: 'EXEC_GRANT_REQUIRED',
            reason:
              'Running commands on this device requires an active exec grant from the device owner or a workspace owner.',
          };
        }
        matchedExecGrantId = acquired.grant.id;
        singleUseExecGrant = acquired.singleUse;
      } else {
        const grant = await grantModel.findActiveForDevice({
          context: callerContext,
          deviceId: device.deviceId,
          deviceUuid: device.id,
          granteeId: userId,
          legacyDeviceId: binding?.legacyDeviceId,
          now,
        });
        if (!grant) {
          return {
            allowed: false,
            code: 'EXEC_GRANT_REQUIRED',
            reason:
              'Running commands on this device requires an active exec grant from the device owner or a workspace owner.',
          };
        }
        matchedExecGrantId = grant.id;
        singleUseExecGrant = grant.scope === 'once';
      }
    }

    const grantRevision = computeGrantRevision([
      workspaceId,
      device.id,
      binding?.id,
      binding?.revision,
      matchedExecGrantId,
    ]);

    return {
      allowed: true,
      binding,
      device,
      dispatchContext: {
        allowedRoots,
        callerUserId: userId,
        grantRevision,
        workspaceId,
      },
      grantRevision,
      matchedExecGrantId,
      owner,
      routingTargets: {
        canonicalDeviceId: device.deviceId,
        legacyDeviceId: binding?.legacyDeviceId ?? null,
      },
      singleUseExecGrant,
    };
  };

  /**
   * Resolve a direct `lh device exec <deviceId>` call made without an explicit
   * workspace context.
   *
   * 1. Personal devices owned by `userId` resolve directly in personal scope.
   * 2. Otherwise, check ONLY the workspaces where `userId` currently holds an
   *    active membership (`workspace_members.deleted_at IS NULL`) and enforce
   *    the full per-device `exec` authorization check in real time.
   *    Leaving a workspace immediately revokes direct exec access.
   */
  resolveDirectExecDevice = async (
    params: ResolveDirectExecDeviceParams,
  ): Promise<DirectExecDeviceDecision> => {
    const {
      agentId,
      channelId,
      consumeExecGrant = false,
      db,
      now = new Date(),
      operationId,
      rawDeviceId,
      userId,
      workingDirectory,
    } = params;

    const personal = await this.resolvePersonalDevice({ db, rawDeviceId, userId });
    if (personal.allowed || personal.code === 'HIDDEN_BRAIN') {
      return { ...personal, resolvedWorkspaceId: undefined };
    }

    const memberships = await db
      .select({ role: workspaceMembers.role, workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.userId, userId), isNull(workspaceMembers.deletedAt)));

    if (memberships.length === 0) {
      return {
        allowed: false,
        code: 'NOT_FOUND',
        reason: `Device "${rawDeviceId}" not found.`,
      };
    }

    const roleByWorkspace = new Map<string, WorkspaceRole>(
      memberships.map((m) => [m.workspaceId, m.role as WorkspaceRole]),
    );
    const activeWorkspaceIds = [...roleByWorkspace.keys()];

    const [boundCandidates, legacyCandidates] = await Promise.all([
      db
        .select({ workspaceId: deviceWorkspaceBindings.workspaceId })
        .from(deviceWorkspaceBindings)
        .innerJoin(devices, eq(deviceWorkspaceBindings.deviceUuid, devices.id))
        .where(
          and(
            inArray(deviceWorkspaceBindings.workspaceId, activeWorkspaceIds),
            isNull(deviceWorkspaceBindings.revokedAt),
            or(
              eq(deviceWorkspaceBindings.legacyDeviceId, rawDeviceId),
              eq(devices.deviceId, rawDeviceId),
            ),
          ),
        ),
      db
        .select({ workspaceId: devices.workspaceId })
        .from(devices)
        .where(
          and(
            inArray(devices.workspaceId, activeWorkspaceIds),
            eq(devices.deviceId, rawDeviceId),
            isNull(devices.canonicalDeviceUuid),
          ),
        ),
    ]);

    const candidateWorkspaceIds = [
      ...new Set([
        ...boundCandidates.map((r) => r.workspaceId),
        ...legacyCandidates.map((r) => r.workspaceId).filter((id): id is string => Boolean(id)),
      ]),
    ];

    let firstDenial: DirectExecDeviceDecision | undefined;
    for (const workspaceId of candidateWorkspaceIds) {
      const workspaceRole = roleByWorkspace.get(workspaceId);
      const decision = await this.resolveCallableDevice({
        action: 'exec',
        agentId,
        channelId,
        consumeExecGrant,
        db,
        now,
        operationId,
        rawDeviceId,
        userId,
        workingDirectory,
        workspaceId,
        workspaceRole,
      });
      if (decision.allowed) {
        return { ...decision, resolvedWorkspaceId: workspaceId };
      }
      if (!firstDenial && decision.code !== 'NOT_FOUND') {
        firstDenial = { ...decision, resolvedWorkspaceId: workspaceId };
      }
    }

    return (
      firstDenial ?? {
        allowed: false,
        code: 'NOT_FOUND',
        reason: `Device "${rawDeviceId}" not found.`,
      }
    );
  };

  private resolvePersonalDevice = async (params: {
    db: LobeChatDatabase;
    rawDeviceId: string;
    userId: string;
  }): Promise<DeviceAccessDecision> => {
    const { db, rawDeviceId, userId } = params;

    const [device] = await db
      .select()
      .from(devices)
      .where(
        and(
          eq(devices.deviceId, rawDeviceId),
          isNull(devices.canonicalDeviceUuid),
          or(
            and(eq(devices.ownerType, 'user'), eq(devices.ownerId, userId)),
            and(isNull(devices.ownerId), isNull(devices.workspaceId), eq(devices.userId, userId)),
          ),
        ),
      )
      .limit(1);

    if (!device) {
      // Explicitly surface isolation denial if the user tries to invoke a
      // workspace-owned device they provisioned from personal scope.
      const [wsOwned] = await db
        .select()
        .from(devices)
        .where(
          and(
            eq(devices.deviceId, rawDeviceId),
            eq(devices.ownerType, 'workspace'),
            eq(devices.userId, userId),
          ),
        )
        .limit(1);
      if (wsOwned) {
        return {
          allowed: false,
          code: 'WORKSPACE_OWNED_ISOLATED',
          reason: 'Workspace-owned devices cannot be accessed from personal scope.',
        };
      }
      return {
        allowed: false,
        code: 'NOT_FOUND',
        reason: `Personal device "${rawDeviceId}" not found.`,
      };
    }

    if (isHiddenBrainDevice(device)) {
      return {
        allowed: false,
        code: 'HIDDEN_BRAIN',
        reason: HIDDEN_BRAIN_OPERABLE_REFUSAL,
      };
    }

    const owner = resolveDeviceOwner(device);
    if (owner.ownerType !== 'user' || owner.ownerId !== userId) {
      return {
        allowed: false,
        code: 'FORBIDDEN',
        reason: 'Only the device owner can access this personal device.',
      };
    }

    const grantRevision = computeGrantRevision(['personal', device.id, owner.ownerId]);
    return {
      allowed: true,
      binding: null,
      device,
      dispatchContext: {
        callerUserId: userId,
        grantRevision,
      },
      grantRevision,
      owner,
      routingTargets: {
        canonicalDeviceId: device.deviceId,
        legacyDeviceId: null,
      },
    };
  };

  private resolveWorkspaceTarget = async (
    db: LobeChatDatabase,
    workspaceId: string,
    rawDeviceId: string,
  ): Promise<{ binding: DeviceWorkspaceBindingItem | null; device: DeviceItem } | null> => {
    const bindingModel = new DeviceWorkspaceBindingModel(db);
    const activeBound = await bindingModel.findActiveInWorkspace(workspaceId, rawDeviceId);
    if (activeBound) {
      return { binding: activeBound.binding, device: activeBound.device };
    }

    // Legacy fallback for unbackfilled workspace rows only. If any binding
    // history exists (e.g. a binding was explicitly revoked), never fall back
    // to the legacy row and bypass revocation.
    const [legacyRow] = await db
      .select()
      .from(devices)
      .where(and(eq(devices.workspaceId, workspaceId), eq(devices.deviceId, rawDeviceId)))
      .limit(1);

    if (!legacyRow) return null;
    if (legacyRow.canonicalDeviceUuid) return null;

    const hasHistory = await this.hasBindingHistory(
      db,
      workspaceId,
      legacyRow.id,
      legacyRow.deviceId,
    );
    if (hasHistory) return null;

    return { binding: null, device: legacyRow };
  };

  private hasBindingHistory = async (
    db: LobeChatDatabase,
    workspaceId: string,
    deviceUuid: string,
    deviceId: string,
  ): Promise<boolean> => {
    const [row] = await db
      .select({ id: deviceWorkspaceBindings.id })
      .from(deviceWorkspaceBindings)
      .where(
        and(
          eq(deviceWorkspaceBindings.workspaceId, workspaceId),
          or(
            eq(deviceWorkspaceBindings.deviceUuid, deviceUuid),
            eq(deviceWorkspaceBindings.legacyDeviceId, deviceId),
          ),
        ),
      )
      .limit(1);
    return !!row;
  };

  private findForeignWorkspaceOwnedDevice = async (
    db: LobeChatDatabase,
    workspaceId: string,
    rawDeviceId: string,
  ): Promise<DeviceItem | undefined> => {
    const [row] = await db
      .select()
      .from(devices)
      .where(and(eq(devices.deviceId, rawDeviceId), eq(devices.ownerType, 'workspace')))
      .limit(1);
    if (row && resolveDeviceOwner(row).ownerId !== workspaceId) return row;
    return undefined;
  };
}
