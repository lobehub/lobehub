// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { DeviceModel } from '../../models/device';
import { DeviceCredentialModel } from '../../models/deviceCredential';
import { DeviceExecGrantModel } from '../../models/deviceExecGrant';
import {
  backfillDeviceAuthBindings,
  DeviceWorkspaceBindingModel,
  HiddenBrainBindingError,
  resolveDeviceOwner,
  WorkspaceOwnedDeviceExportError,
} from '../../models/deviceWorkspaceBinding';
import { WorkspaceMemberModel } from '../../models/workspaceMember';
import {
  channelMemberGrants,
  channelMembers,
  channels,
  deviceCredentials,
  deviceExecGrants,
  devices,
  deviceWorkspaceBindings,
  users,
  workspaces,
} from '..';

const db = await getTestDB();

const ownerId = 'dab-owner';
const memberId = 'dab-member';
const wsA = 'dab-ws-a';
const wsB = 'dab-ws-b';

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values([{ id: ownerId }, { id: memberId }]);
  await db.insert(workspaces).values([
    { id: wsA, name: 'Workspace A', primaryOwnerId: ownerId, slug: wsA },
    { id: wsB, name: 'Workspace B', primaryOwnerId: ownerId, slug: wsB },
  ]);
});

afterEach(async () => {
  await db.delete(users);
});

describe('Device Auth Decoupling Schema, Backfill & Models', () => {
  describe('backfillDeviceAuthBindings', () => {
    it('classifies ownership accurately, links shadow rows, skips hidden Brain, backfills grant UUIDs, and is idempotent', async () => {
      // 1. Personal laptop (owner_id deliberately NULL to simulate pre-0266 row)
      const [personalMac] = await db
        .insert(devices)
        .values({
          deviceId: 'mac-personal-1',
          friendlyName: 'My MacBook',
          identitySource: 'machine-id',
          userId: ownerId,
          workspaceId: null,
        })
        .returning();

      // 2. Shared shadow row of that laptop in wsA
      const [shadowMac] = await db
        .insert(devices)
        .values({
          deviceId: 'mac-shadow-wsa',
          friendlyName: 'Mac in WS A',
          identitySource: 'machine-id',
          sharedFromDeviceId: personalMac.deviceId,
          userId: ownerId,
          visibility: 'public',
          workingDirs: [{ path: '/Users/owner/work' }],
          workspaceId: wsA,
        })
        .returning();

      // 3. Non-managed `lh connect --workspace` personal server (e.g. Hetzner)
      const [hetzner] = await db
        .insert(devices)
        .values({
          deviceId: 'hetzner-12c64g',
          friendlyName: 'Hetzner 12C64G',
          identitySource: 'machine-id',
          userId: ownerId,
          visibility: 'public',
          workspaceId: wsA,
        })
        .returning();

      // 4. Workspace-scoped managed cloud device (normal)
      const [wsCloud] = await db
        .insert(devices)
        .values({
          deviceId: 'cloud-ws-1',
          friendlyName: 'Team Cloud Box',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          metadata: { role: 'worker' },
          userId: ownerId,
          visibility: 'public',
          workspaceId: wsA,
        })
        .returning();

      // 5. Hidden coding-plan Brain node (must never be bound)
      const [hiddenBrain] = await db
        .insert(devices)
        .values({
          deviceId: 'cloud-brain-hidden',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          metadata: { role: 'coding-plan-brain' },
          userId: ownerId,
          visibility: 'public',
          workspaceId: wsA,
        })
        .returning();

      // Historical exec grant referencing the shadow legacy deviceId
      const [execGrant] = await db
        .insert(deviceExecGrants)
        .values({
          action: 'exec',
          deviceId: shadowMac.deviceId,
          grantedBy: ownerId,
          granteeId: memberId,
          scope: 'user',
          status: 'approved',
          workspaceId: wsA,
        })
        .returning();

      // Historical channel member grant referencing the personal deviceId
      const [ch] = await db
        .insert(channels)
        .values({ title: 'Eng', userId: ownerId, workspaceId: wsA })
        .returning();
      const [chMember] = await db
        .insert(channelMembers)
        .values({ actorType: 'user', channelId: ch.id, role: 'member', userId: memberId })
        .returning();
      const [chGrant] = await db
        .insert(channelMemberGrants)
        .values({
          channelId: ch.id,
          deviceId: personalMac.deviceId,
          deviceOwnerId: ownerId,
          memberId: chMember.id,
          requestedByMemberId: chMember.id,
          workingDirectory: '/Users/owner/work',
        })
        .returning();

      await backfillDeviceAuthBindings(db);
      // Second invocation must be completely idempotent.
      await backfillDeviceAuthBindings(db);

      const refreshed = await db.select().from(devices);
      const byId = new Map(refreshed.map((d) => [d.id, d]));

      // Personal laptop: user-owned
      expect(byId.get(personalMac.id)?.ownerType).toBe('user');
      expect(byId.get(personalMac.id)?.ownerId).toBe(ownerId);

      // Shadow row: linked to canonical personal laptop
      expect(byId.get(shadowMac.id)?.canonicalDeviceUuid).toBe(personalMac.id);
      expect(byId.get(shadowMac.id)?.ownerType).toBe('user');
      expect(byId.get(shadowMac.id)?.ownerId).toBe(ownerId);

      // Non-managed workspace server: MUST remain user-owned (never confiscated!)
      expect(byId.get(hetzner.id)?.ownerType).toBe('user');
      expect(byId.get(hetzner.id)?.ownerId).toBe(ownerId);

      // Workspace managed cloud device: workspace-owned
      expect(byId.get(wsCloud.id)?.ownerType).toBe('workspace');
      expect(byId.get(wsCloud.id)?.ownerId).toBe(wsA);

      // Bindings created: shadowMac -> canonical personalMac, hetzner, wsCloud; NOT hiddenBrain
      const bindings = await db
        .select()
        .from(deviceWorkspaceBindings)
        .where(eq(deviceWorkspaceBindings.workspaceId, wsA));
      expect(bindings).toHaveLength(3);

      const macBinding = bindings.find((b) => b.deviceUuid === personalMac.id);
      expect(macBinding).toBeDefined();
      expect(macBinding?.legacyDeviceId).toBe(shadowMac.deviceId);
      expect(macBinding?.visibility).toBe('public');
      expect(macBinding?.displayName).toBe('Mac in WS A');
      expect(macBinding?.workingDirs).toEqual([{ path: '/Users/owner/work' }]);

      expect(bindings.some((b) => b.deviceUuid === hetzner.id)).toBe(true);
      expect(bindings.some((b) => b.deviceUuid === wsCloud.id)).toBe(true);
      expect(bindings.some((b) => b.deviceUuid === hiddenBrain.id)).toBe(false);

      // Grant device_uuid backfills point to canonical UUIDs
      const [updatedExecGrant] = await db
        .select()
        .from(deviceExecGrants)
        .where(eq(deviceExecGrants.id, execGrant.id));
      expect(updatedExecGrant.deviceUuid).toBe(personalMac.id);

      const [updatedChGrant] = await db
        .select()
        .from(channelMemberGrants)
        .where(eq(channelMemberGrants.id, chGrant.id));
      expect(updatedChGrant.deviceUuid).toBe(personalMac.id);

      // Revoking a binding and re-running backfill must NOT resurrect workspace access.
      const bindingModel = new DeviceWorkspaceBindingModel(db);
      await bindingModel.revokeById(macBinding!.id, ownerId);
      await backfillDeviceAuthBindings(db);
      expect(await bindingModel.findActiveInWorkspace(wsA, personalMac.deviceId)).toBeUndefined();
      expect(await bindingModel.findActiveInWorkspace(wsA, shadowMac.deviceId)).toBeUndefined();

      // Hard-deleting a device sets grant device_uuid to NULL while preserving audit records.
      await db.delete(devices).where(eq(devices.id, personalMac.id));
      const [preservedExecGrant] = await db
        .select()
        .from(deviceExecGrants)
        .where(eq(deviceExecGrants.id, execGrant.id));
      expect(preservedExecGrant).toBeDefined();
      expect(preservedExecGrant.deviceUuid).toBeNull();
    });
  });

  describe('DeviceWorkspaceBindingModel invariants', () => {
    it('allows multi-workspace bindings with isolated policies and dual canonical/legacy lookup', async () => {
      const deviceModel = new DeviceModel(db, ownerId);
      const bindingModel = new DeviceWorkspaceBindingModel(db);

      const personal = await deviceModel.register({
        deviceId: 'mac-multi',
        identitySource: 'machine-id',
      });
      expect(resolveDeviceOwner(personal)).toEqual({ ownerId, ownerType: 'user' });

      const bindA = await bindingModel.upsertBinding({
        allowedWorkingDirs: ['/work/a'],
        deviceUuid: personal.id,
        grantedBy: ownerId,
        legacyDeviceId: 'legacy-mac-a',
        visibility: 'public',
        workspaceId: wsA,
      });
      const bindB = await bindingModel.upsertBinding({
        allowedWorkingDirs: ['/work/b'],
        deviceUuid: personal.id,
        grantedBy: ownerId,
        visibility: 'private',
        workspaceId: wsB,
      });

      expect(bindA.id).not.toBe(bindB.id);
      expect(await bindingModel.listForDevice(personal.id)).toHaveLength(2);

      // Dual ID resolution in wsA
      const byCanonical = await bindingModel.findActiveInWorkspace(wsA, 'mac-multi');
      const byLegacy = await bindingModel.findActiveInWorkspace(wsA, 'legacy-mac-a');
      expect(byCanonical?.binding.id).toBe(bindA.id);
      expect(byLegacy?.binding.id).toBe(bindA.id);

      // Policy update rotates revision
      const updated = await bindingModel.updatePolicy(bindA.id, {
        allowedWorkingDirs: ['/work/a', '/work/shared'],
      });
      expect(updated?.revision).not.toBe(bindA.revision);

      // Revoking removes from active lookup and rotates revision
      const revoked = await bindingModel.revokeById(bindA.id, ownerId);
      expect(revoked?.revokedAt).not.toBeNull();
      expect(revoked?.revision).not.toBe(updated?.revision);
      expect(await bindingModel.findActiveInWorkspace(wsA, 'mac-multi')).toBeUndefined();

      // Re-binding with the same legacyDeviceId after revocation succeeds cleanly
      const rebound = await bindingModel.upsertBinding({
        deviceUuid: personal.id,
        grantedBy: ownerId,
        legacyDeviceId: 'legacy-mac-a',
        visibility: 'private',
        workspaceId: wsA,
      });
      expect(rebound.id).not.toBe(bindA.id);
      expect(rebound.revokedAt).toBeNull();
    });

    it('blocks exporting a workspace-owned device to another workspace and blocks hidden Brain bindings', async () => {
      const bindingModel = new DeviceWorkspaceBindingModel(db);

      const [wsOwned] = await db
        .insert(devices)
        .values({
          deviceId: 'ws-owned-cloud',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          ownerId: wsA,
          ownerType: 'workspace',
          userId: ownerId,
          visibility: 'public',
          workspaceId: wsA,
        })
        .returning();

      await expect(
        bindingModel.upsertBinding({
          deviceUuid: wsOwned.id,
          grantedBy: ownerId,
          visibility: 'public',
          workspaceId: wsB,
        }),
      ).rejects.toThrow(WorkspaceOwnedDeviceExportError);

      // Binding inside its OWN workspace succeeds
      const ownBinding = await bindingModel.upsertBinding({
        deviceUuid: wsOwned.id,
        grantedBy: ownerId,
        visibility: 'public',
        workspaceId: wsA,
      });
      expect(ownBinding.workspaceId).toBe(wsA);

      const [brain] = await db
        .insert(devices)
        .values({
          deviceId: 'hidden-brain-1',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          metadata: { role: 'coding-plan-brain' },
          ownerId: wsA,
          ownerType: 'workspace',
          userId: ownerId,
          workspaceId: wsA,
        })
        .returning();

      await expect(
        bindingModel.upsertBinding({
          deviceUuid: brain.id,
          grantedBy: ownerId,
          workspaceId: wsA,
        }),
      ).rejects.toThrow(HiddenBrainBindingError);
    });
  });

  describe('DeviceCredentialModel', () => {
    it('issues, verifies with SHA-256 hash only, rejects wrong/expired/revoked secrets, and supports revokeAll', async () => {
      const deviceModel = new DeviceModel(db, ownerId);
      const credModel = new DeviceCredentialModel(db);
      const dev = await deviceModel.register({
        deviceId: 'headless-srv-1',
        identitySource: 'machine-id',
      });

      const { credential, plainSecret } = await credModel.issue({
        createdBy: ownerId,
        deviceUuid: dev.id,
        label: 'Primary daemon',
      });
      expect(plainSecret.startsWith('lhdev_')).toBe(true);
      expect(credential.secretHash).not.toBe(plainSecret);
      expect(credential.secretHash).toHaveLength(64);

      // Wrong secret fails
      expect(await credModel.verify(dev.id, 'lhdev_wrong')).toBeNull();

      // Valid secret passes and updates lastUsedAt
      const verified = await credModel.verify(dev.id, plainSecret);
      expect(verified?.id).toBe(credential.id);
      expect(verified?.lastUsedAt).toBeInstanceOf(Date);

      // Expired credential fails
      const expired = await credModel.issue({
        createdBy: ownerId,
        deviceUuid: dev.id,
        expiresAt: new Date(Date.now() - 60_000),
        label: 'Expired token',
      });
      expect(await credModel.verify(dev.id, expired.plainSecret)).toBeNull();

      // Revoked credential fails
      await credModel.revoke(credential.id, ownerId);
      expect(await credModel.verify(dev.id, plainSecret)).toBeNull();

      // Revoke all
      await credModel.issue({ createdBy: ownerId, deviceUuid: dev.id, label: 'Second' });
      expect(await credModel.revokeAllForDevice(dev.id, ownerId)).toBeGreaterThanOrEqual(2);
      expect(await credModel.listForDevice(dev.id)).toHaveLength(0);

      const stored = await db
        .select()
        .from(deviceCredentials)
        .where(eq(deviceCredentials.deviceUuid, dev.id));
      expect(stored.every((row) => row.revokedAt !== null)).toBe(true);
    });
  });

  describe('WorkspaceMemberModel.removeMember cascade', () => {
    it('revokes departing member bindings and exec grants while preserving workspace-owned public devices', async () => {
      const wsMemberModel = new WorkspaceMemberModel(db, ownerId);
      await wsMemberModel.addMember({ role: 'member', userId: memberId, workspaceId: wsA });

      const bindingModel = new DeviceWorkspaceBindingModel(db);
      const memberDevice = await new DeviceModel(db, memberId).register({
        deviceId: 'member-hetzner',
        identitySource: 'machine-id',
      });

      // Member mounted their own server as public in wsA
      const memberBinding = await bindingModel.upsertBinding({
        deviceUuid: memberDevice.id,
        grantedBy: memberId,
        visibility: 'public',
        workspaceId: wsA,
      });

      // Workspace-owned cloud box initially registered by memberId as public
      const [wsCloud] = await db
        .insert(devices)
        .values({
          deviceId: 'team-managed-cloud',
          identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
          ownerId: wsA,
          ownerType: 'workspace',
          userId: memberId,
          visibility: 'public',
          workspaceId: wsA,
        })
        .returning();
      const wsCloudBinding = await bindingModel.upsertBinding({
        deviceUuid: wsCloud.id,
        grantedBy: memberId,
        visibility: 'public',
        workspaceId: wsA,
      });

      // Member also held an approved exec grant on wsCloud
      const grantModel = new DeviceExecGrantModel(db, wsA);
      const execGrant = await grantModel.grant({
        deviceId: wsCloud.deviceId,
        deviceUuid: wsCloud.id,
        grantedBy: ownerId,
        granteeId: memberId,
      });

      // Remove member from wsA
      await wsMemberModel.removeMember(wsA, memberId);

      // Member's user-owned public binding is revoked
      const [revokedMemberBinding] = await db
        .select()
        .from(deviceWorkspaceBindings)
        .where(eq(deviceWorkspaceBindings.id, memberBinding.id));
      expect(revokedMemberBinding.revokedAt).not.toBeNull();

      // Workspace-owned public device binding survives
      const [survivingWsBinding] = await db
        .select()
        .from(deviceWorkspaceBindings)
        .where(eq(deviceWorkspaceBindings.id, wsCloudBinding.id));
      expect(survivingWsBinding.revokedAt).toBeNull();

      // Member's exec grant is revoked
      const [revokedGrant] = await db
        .select()
        .from(deviceExecGrants)
        .where(and(eq(deviceExecGrants.id, execGrant.id)));
      expect(revokedGrant.revokedAt).not.toBeNull();
    });
  });

  describe('DeviceModel ownership dual-write', () => {
    it('stamps user ownership on both personal and client-enrolled workspace devices', async () => {
      const model = new DeviceModel(db, ownerId, wsA);
      const personal = await model.register({
        deviceId: 'own-mac',
        identitySource: 'machine-id',
      });
      expect(personal.ownerType).toBe('user');
      expect(personal.ownerId).toBe(ownerId);

      const wsEnrolled = await model.registerWorkspaceDevice({
        deviceId: 'own-linux',
        identitySource: 'machine-id',
        visibility: 'public',
        workspaceId: wsA,
      });
      expect(wsEnrolled.ownerType).toBe('user');
      expect(wsEnrolled.ownerId).toBe(ownerId);
    });
  });
});
