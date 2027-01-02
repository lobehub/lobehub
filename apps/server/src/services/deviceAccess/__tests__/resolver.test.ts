// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { DeviceModel } from '@/database/models/device';
import { DeviceExecGrantModel } from '@/database/models/deviceExecGrant';
import { DeviceWorkspaceBindingModel } from '@/database/models/deviceWorkspaceBinding';
import { devices, users, workspaceMembers, workspaces } from '@/database/schemas';

import { DeviceAccessResolver } from '../resolver';

const db = await getTestDB();
const resolver = new DeviceAccessResolver();

const wsOwnerId = 'dar-ws-owner';
const deviceOwnerId = 'dar-device-owner';
const memberId = 'dar-member';
const adminId = 'dar-admin';
const viewerId = 'dar-viewer';
const wsA = 'dar-ws-a';
const wsB = 'dar-ws-b';

beforeEach(async () => {
  await db.delete(users);
  await db
    .insert(users)
    .values([
      { id: wsOwnerId },
      { id: deviceOwnerId },
      { id: memberId },
      { id: adminId },
      { id: viewerId },
    ]);
  await db.insert(workspaces).values([
    { id: wsA, name: 'Workspace A', primaryOwnerId: wsOwnerId, slug: wsA },
    { id: wsB, name: 'Workspace B', primaryOwnerId: wsOwnerId, slug: wsB },
  ]);
});

afterEach(async () => {
  await db.delete(users);
});

describe('DeviceAccessResolver', () => {
  describe('personal scope', () => {
    it('lists and resolves the owner’s canonical personal devices while isolating workspace-owned devices', async () => {
      const personal = await new DeviceModel(db, deviceOwnerId).register({
        deviceId: 'mac-personal',
        identitySource: 'machine-id',
      });
      // Shadow row pointing to personal must not duplicate personal listing
      await db.insert(devices).values({
        canonicalDeviceUuid: personal.id,
        deviceId: 'mac-shadow',
        identitySource: 'machine-id',
        ownerId: deviceOwnerId,
        ownerType: 'user',
        userId: deviceOwnerId,
        workspaceId: wsA,
      });
      // Workspace-owned cloud device created by deviceOwnerId must stay isolated in wsA
      await db.insert(devices).values({
        deviceId: 'cloud-ws-only',
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        ownerId: wsA,
        ownerType: 'workspace',
        userId: deviceOwnerId,
        visibility: 'public',
        workspaceId: wsA,
      });

      const visible = await resolver.listVisibleDevices({ db, userId: deviceOwnerId });
      expect(visible.map((v) => v.device.deviceId)).toEqual(['mac-personal']);

      const allowed = await resolver.resolveCallableDevice({
        action: 'stream',
        db,
        rawDeviceId: 'mac-personal',
        userId: deviceOwnerId,
      });
      expect(allowed.allowed).toBe(true);
      if (allowed.allowed) {
        expect(allowed.dispatchContext.callerUserId).toBe(deviceOwnerId);
        expect(allowed.dispatchContext.workspaceId).toBeUndefined();
        expect(allowed.routingTargets).toEqual({
          canonicalDeviceId: 'mac-personal',
          legacyDeviceId: null,
        });
      }

      // Workspace-owned device cannot be called from personal scope
      const isolated = await resolver.resolveCallableDevice({
        action: 'view',
        db,
        rawDeviceId: 'cloud-ws-only',
        userId: deviceOwnerId,
      });
      expect(isolated).toMatchObject({ allowed: false, code: 'WORKSPACE_OWNED_ISOLATED' });
    });
  });

  describe('workspace scope authorization matrix', () => {
    it('enforces all 6 actions across roles, resolves legacyDeviceId, and matches Layer 3 exec grants', async () => {
      const deviceModel = new DeviceModel(db, deviceOwnerId);
      const personal = await deviceModel.register({
        deviceId: 'canonical-mac',
        identitySource: 'machine-id',
      });
      await deviceModel.update('canonical-mac', {
        workingDirs: [{ path: '/workspace/project-a' }],
      });
      const bindingModel = new DeviceWorkspaceBindingModel(db);
      const binding = await bindingModel.upsertBinding({
        deviceUuid: personal.id,
        grantedBy: deviceOwnerId,
        legacyDeviceId: 'legacy-shadow-mac',
        visibility: 'public',
        workspaceId: wsA,
      });

      // Stream is strictly device user-owner ONLY (even workspace owner is denied)
      const ownerStream = await resolver.resolveCallableDevice({
        action: 'stream',
        db,
        rawDeviceId: 'legacy-shadow-mac',
        userId: deviceOwnerId,
        workspaceId: wsA,
        workspaceRole: 'member',
      });
      expect(ownerStream.allowed).toBe(true);
      if (ownerStream.allowed) {
        expect(ownerStream.routingTargets).toEqual({
          canonicalDeviceId: 'canonical-mac',
          legacyDeviceId: 'legacy-shadow-mac',
        });
        expect(ownerStream.dispatchContext.allowedRoots).toEqual(['/workspace/project-a']);
      }

      const wsOwnerStream = await resolver.resolveCallableDevice({
        action: 'stream',
        db,
        rawDeviceId: 'canonical-mac',
        userId: wsOwnerId,
        workspaceId: wsA,
        workspaceRole: 'owner',
      });
      expect(wsOwnerStream).toMatchObject({ allowed: false, code: 'FORBIDDEN' });

      // Viewer: can view, cannot operate/run/exec/manage
      const viewerView = await resolver.resolveCallableDevice({
        action: 'view',
        db,
        rawDeviceId: 'canonical-mac',
        userId: viewerId,
        workspaceId: wsA,
        workspaceRole: 'viewer',
      });
      expect(viewerView.allowed).toBe(true);

      for (const action of ['operate', 'run', 'exec', 'manage'] as const) {
        const res = await resolver.resolveCallableDevice({
          action,
          db,
          rawDeviceId: 'canonical-mac',
          userId: viewerId,
          workspaceId: wsA,
          workspaceRole: 'viewer',
        });
        expect(res).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
      }

      // Admin: can manage public binding
      const adminManage = await resolver.resolveCallableDevice({
        action: 'manage',
        db,
        rawDeviceId: 'canonical-mac',
        userId: adminId,
        workspaceId: wsA,
        workspaceRole: 'admin',
      });
      expect(adminManage.allowed).toBe(true);

      // Member: can operate/run, denied manage, and exec requires Layer 3 grant
      const memberRun = await resolver.resolveCallableDevice({
        action: 'run',
        db,
        rawDeviceId: 'canonical-mac',
        userId: memberId,
        workingDirectory: '/workspace/project-a/packages/app',
        workspaceId: wsA,
        workspaceRole: 'member',
      });
      expect(memberRun.allowed).toBe(true);

      const memberManage = await resolver.resolveCallableDevice({
        action: 'manage',
        db,
        rawDeviceId: 'canonical-mac',
        userId: memberId,
        workspaceId: wsA,
        workspaceRole: 'member',
      });
      expect(memberManage).toMatchObject({ allowed: false, code: 'FORBIDDEN' });

      const execBeforeGrant = await resolver.resolveCallableDevice({
        action: 'exec',
        db,
        rawDeviceId: 'canonical-mac',
        userId: memberId,
        workingDirectory: '/workspace/project-a',
        workspaceId: wsA,
        workspaceRole: 'member',
      });
      expect(execBeforeGrant).toMatchObject({ allowed: false, code: 'EXEC_GRANT_REQUIRED' });

      // Grant exec using the legacy deviceId (simulating historical grant)
      const grantModel = new DeviceExecGrantModel(db, wsA);
      const grant = await grantModel.grant({
        deviceId: 'legacy-shadow-mac',
        deviceUuid: personal.id,
        grantedBy: deviceOwnerId,
        granteeId: memberId,
      });

      const execAfterGrant = await resolver.resolveCallableDevice({
        action: 'exec',
        db,
        rawDeviceId: 'canonical-mac',
        userId: memberId,
        workingDirectory: '/workspace/project-a',
        workspaceId: wsA,
        workspaceRole: 'member',
      });
      expect(execAfterGrant.allowed).toBe(true);
      if (execAfterGrant.allowed) {
        expect(execAfterGrant.matchedExecGrantId).toBe(grant.id);
        expect(execAfterGrant.grantRevision).toHaveLength(24);
      }

      // Directory boundary enforcement: outside root & `..` traversal both denied
      for (const badDir of [
        '/workspace/project-b',
        '/workspace/project-a/../secret',
        '/etc/passwd',
        'relative/path',
      ]) {
        const denied = await resolver.resolveCallableDevice({
          action: 'exec',
          db,
          rawDeviceId: 'canonical-mac',
          userId: memberId,
          workingDirectory: badDir,
          workspaceId: wsA,
          workspaceRole: 'member',
        });
        expect(denied).toMatchObject({ allowed: false, code: 'DIRECTORY_NOT_ALLOWED' });
      }

      // Rotating binding policy rotates grantRevision, and device-level workingDirs updates take effect across workspaces
      const revBefore = execAfterGrant.allowed ? execAfterGrant.grantRevision : '';
      await bindingModel.updatePolicy(binding.id, {
        displayName: 'Team Mac',
      });
      await deviceModel.update('canonical-mac', {
        workingDirs: [{ path: '/workspace/project-a' }, { path: '/workspace/project-c' }],
      });
      const execAfterPolicyChange = await resolver.resolveCallableDevice({
        action: 'exec',
        db,
        rawDeviceId: 'canonical-mac',
        userId: memberId,
        workingDirectory: '/workspace/project-c/sub',
        workspaceId: wsA,
        workspaceRole: 'member',
      });
      expect(execAfterPolicyChange.allowed).toBe(true);
      if (execAfterPolicyChange.allowed) {
        expect(execAfterPolicyChange.grantRevision).not.toBe(revBefore);
      }

      // Revoking binding blocks access immediately (no fallback bypass)
      await bindingModel.revokeById(binding.id, deviceOwnerId);
      const afterRevoke = await resolver.resolveCallableDevice({
        action: 'exec',
        db,
        rawDeviceId: 'legacy-shadow-mac',
        userId: memberId,
        workspaceId: wsA,
        workspaceRole: 'member',
      });
      expect(afterRevoke).toMatchObject({ allowed: false, code: 'NOT_FOUND' });
    });

    it('blocks private bindings from non-owners, hides Brain nodes, and isolates workspace-owned devices across workspaces', async () => {
      const personal = await new DeviceModel(db, deviceOwnerId).register({
        deviceId: 'private-mac',
        identitySource: 'machine-id',
      });
      const bindingModel = new DeviceWorkspaceBindingModel(db);
      await bindingModel.upsertBinding({
        deviceUuid: personal.id,
        grantedBy: deviceOwnerId,
        visibility: 'private',
        workspaceId: wsA,
      });

      // Hidden Brain node in wsA
      await db.insert(devices).values({
        deviceId: 'ws-hidden-brain',
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        metadata: { role: 'coding-plan-brain' },
        ownerId: wsA,
        ownerType: 'workspace',
        userId: wsOwnerId,
        visibility: 'public',
        workspaceId: wsA,
      });

      // Workspace-owned cloud box in wsA
      const [wsCloud] = await db
        .insert(devices)
        .values({
          deviceId: 'ws-a-cloud',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          ownerId: wsA,
          ownerType: 'workspace',
          userId: wsOwnerId,
          visibility: 'public',
          workspaceId: wsA,
        })
        .returning();
      await bindingModel.upsertBinding({
        deviceUuid: wsCloud.id,
        grantedBy: wsOwnerId,
        visibility: 'public',
        workspaceId: wsA,
      });

      // Listing for member in wsA sees only ws-a-cloud (excludes private-mac and hidden Brain)
      const memberList = await resolver.listVisibleDevices({
        db,
        userId: memberId,
        workspaceId: wsA,
      });
      expect(memberList.map((entry) => entry.device.deviceId)).toEqual(['ws-a-cloud']);

      // Member cannot access deviceOwnerId's private binding
      const privateDenied = await resolver.resolveCallableDevice({
        action: 'view',
        db,
        rawDeviceId: 'private-mac',
        userId: memberId,
        workspaceId: wsA,
        workspaceRole: 'member',
      });
      expect(privateDenied).toMatchObject({ allowed: false, code: 'FORBIDDEN' });

      // Hidden Brain is strictly refused
      const brainDenied = await resolver.resolveCallableDevice({
        action: 'view',
        db,
        rawDeviceId: 'ws-hidden-brain',
        userId: wsOwnerId,
        workspaceId: wsA,
        workspaceRole: 'owner',
      });
      expect(brainDenied).toMatchObject({ allowed: false, code: 'HIDDEN_BRAIN' });

      // Workspace-owned device in wsA cannot be accessed from wsB
      const crossWsDenied = await resolver.resolveCallableDevice({
        action: 'view',
        db,
        rawDeviceId: 'ws-a-cloud',
        userId: wsOwnerId,
        workspaceId: wsB,
        workspaceRole: 'owner',
      });
      expect(crossWsDenied).toMatchObject({ allowed: false, code: 'WORKSPACE_OWNED_ISOLATED' });
    });

    it('separates admin visibility/lifecycle from execution entry on private workspace cloud devices', async () => {
      const [privateWsCloud] = await db
        .insert(devices)
        .values({
          deviceId: 'ws-a-private-cloud',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          ownerId: wsA,
          ownerType: 'workspace',
          userId: memberId,
          visibility: 'private',
          workspaceId: wsA,
        })
        .returning();
      const bindingModel = new DeviceWorkspaceBindingModel(db);
      await bindingModel.upsertBinding({
        deviceUuid: privateWsCloud.id,
        grantedBy: memberId,
        visibility: 'private',
        workspaceId: wsA,
      });

      // Assigned member can view, manage, operate, run, and exec
      for (const action of ['view', 'manage', 'operate', 'run', 'exec'] as const) {
        const res = await resolver.resolveCallableDevice({
          action,
          db,
          rawDeviceId: 'ws-a-private-cloud',
          userId: memberId,
          workspaceId: wsA,
          workspaceRole: 'member',
        });
        expect(res.allowed).toBe(true);
      }

      // Workspace admin and workspace owner can ALWAYS view and manage (stop/delete/quota),
      // but CANNOT enter (operate/run/exec/stream) another member's private cloud device.
      for (const [actorId, role] of [
        [adminId, 'admin'],
        [wsOwnerId, 'owner'],
      ] as const) {
        for (const allowedAction of ['view', 'manage'] as const) {
          const res = await resolver.resolveCallableDevice({
            action: allowedAction,
            db,
            rawDeviceId: 'ws-a-private-cloud',
            userId: actorId,
            workspaceId: wsA,
            workspaceRole: role,
          });
          expect(res.allowed).toBe(true);
        }
        for (const blockedAction of ['operate', 'run', 'exec', 'stream'] as const) {
          const res = await resolver.resolveCallableDevice({
            action: blockedAction,
            db,
            rawDeviceId: 'ws-a-private-cloud',
            userId: actorId,
            workspaceId: wsA,
            workspaceRole: role,
          });
          expect(res).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
        }
      }

      // Unrelated member / viewer cannot even view or manage
      for (const action of ['view', 'manage', 'operate', 'run', 'exec'] as const) {
        const res = await resolver.resolveCallableDevice({
          action,
          db,
          rawDeviceId: 'ws-a-private-cloud',
          userId: deviceOwnerId,
          workspaceId: wsA,
          workspaceRole: 'member',
        });
        expect(res).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
      }
    });

    it('supports cross-workspace direct exec only when caller holds active membership AND device exec rights', async () => {
      await db.insert(workspaceMembers).values([
        { role: 'owner', userId: wsOwnerId, workspaceId: wsA },
        { role: 'admin', userId: adminId, workspaceId: wsA },
        { role: 'member', userId: memberId, workspaceId: wsA },
      ]);

      await new DeviceModel(db, memberId).register({
        deviceId: 'member-personal-mac',
        identitySource: 'machine-id',
      });

      const [privateWsCloud] = await db
        .insert(devices)
        .values({
          deviceId: 'ws-direct-private',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          ownerId: wsA,
          ownerType: 'workspace',
          userId: memberId,
          visibility: 'private',
          workspaceId: wsA,
        })
        .returning();
      const [publicWsCloud] = await db
        .insert(devices)
        .values({
          deviceId: 'ws-direct-public',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          ownerId: wsA,
          ownerType: 'workspace',
          userId: wsOwnerId,
          visibility: 'public',
          workspaceId: wsA,
        })
        .returning();
      const bindingModel = new DeviceWorkspaceBindingModel(db);
      await bindingModel.upsertBinding({
        deviceUuid: privateWsCloud.id,
        grantedBy: memberId,
        visibility: 'private',
        workspaceId: wsA,
      });
      await bindingModel.upsertBinding({
        deviceUuid: publicWsCloud.id,
        grantedBy: wsOwnerId,
        visibility: 'public',
        workspaceId: wsA,
      });

      // Personal device resolves without a workspace
      const personalRes = await resolver.resolveDirectExecDevice({
        db,
        rawDeviceId: 'member-personal-mac',
        userId: memberId,
      });
      expect(personalRes).toMatchObject({ allowed: true, resolvedWorkspaceId: undefined });

      // Assigned member can direct-exec their workspace private cloud device without --workspace
      const directPrivate = await resolver.resolveDirectExecDevice({
        db,
        rawDeviceId: 'ws-direct-private',
        userId: memberId,
      });
      expect(directPrivate).toMatchObject({ allowed: true, resolvedWorkspaceId: wsA });

      // Admin/owner cannot direct-exec another member's private workspace cloud device
      const ownerDirectPrivate = await resolver.resolveDirectExecDevice({
        db,
        rawDeviceId: 'ws-direct-private',
        userId: wsOwnerId,
      });
      expect(ownerDirectPrivate).toMatchObject({
        allowed: false,
        code: 'FORBIDDEN',
        resolvedWorkspaceId: wsA,
      });

      // Member needs an active exec grant for a public workspace device
      const publicBeforeGrant = await resolver.resolveDirectExecDevice({
        db,
        rawDeviceId: 'ws-direct-public',
        userId: memberId,
      });
      expect(publicBeforeGrant).toMatchObject({
        allowed: false,
        code: 'EXEC_GRANT_REQUIRED',
        resolvedWorkspaceId: wsA,
      });

      await new DeviceExecGrantModel(db, wsA).grant({
        deviceId: 'ws-direct-public',
        deviceUuid: publicWsCloud.id,
        grantedBy: wsOwnerId,
        granteeId: memberId,
      });
      const publicAfterGrant = await resolver.resolveDirectExecDevice({
        db,
        rawDeviceId: 'ws-direct-public',
        userId: memberId,
      });
      expect(publicAfterGrant).toMatchObject({ allowed: true, resolvedWorkspaceId: wsA });

      // Leaving the workspace (soft-deleted membership) immediately revokes direct exec
      const { and, eq } = await import('drizzle-orm');
      await db
        .update(workspaceMembers)
        .set({ deletedAt: new Date() })
        .where(and(eq(workspaceMembers.workspaceId, wsA), eq(workspaceMembers.userId, memberId)));

      const afterLeave = await resolver.resolveDirectExecDevice({
        db,
        rawDeviceId: 'ws-direct-private',
        userId: memberId,
      });
      expect(afterLeave).toMatchObject({ allowed: false, code: 'NOT_FOUND' });
    });
  });
});
