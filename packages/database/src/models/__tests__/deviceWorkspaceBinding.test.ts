// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { devices, deviceWorkspaceBindings, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import {
  DeviceWorkspaceBindingModel,
  HiddenBrainBindingError,
  resolveDeviceOwner,
  WorkspaceOwnedDeviceExportError,
} from '../deviceWorkspaceBinding';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'dwb-user';
const otherUserId = 'dwb-other-user';
const wsId = 'dwb-ws';
const otherWsId = 'dwb-other-ws';

const model = new DeviceWorkspaceBindingModel(serverDB);

const insertDevice = async (
  overrides: Partial<typeof devices.$inferInsert> & { deviceId: string },
) => {
  const [row] = await serverDB
    .insert(devices)
    .values({ identitySource: 'machine-id', userId, ...overrides })
    .returning();

  return row;
};

const cleanup = async () => {
  await serverDB
    .delete(deviceWorkspaceBindings)
    .where(inArray(deviceWorkspaceBindings.workspaceId, [wsId, otherWsId]));
  await serverDB.delete(devices).where(inArray(devices.userId, [userId, otherUserId]));
  await serverDB.delete(workspaces).where(inArray(workspaces.id, [wsId, otherWsId]));
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values([
    { id: wsId, name: 'WS', primaryOwnerId: userId, slug: 'dwb-ws' },
    { id: otherWsId, name: 'WS 2', primaryOwnerId: userId, slug: 'dwb-other-ws' },
  ]);
});

afterEach(async () => {
  await cleanup();
});

describe('resolveDeviceOwner', () => {
  it('returns an explicitly recorded owner as is', () => {
    expect(
      resolveDeviceOwner({
        identitySource: 'machine-id',
        ownerId: 'explicit-owner',
        ownerType: 'workspace',
        userId,
        workspaceId: wsId,
      }),
    ).toEqual({ ownerId: 'explicit-owner', ownerType: 'workspace' });
  });

  it('treats a managed cloud device inside a workspace as workspace owned', () => {
    expect(
      resolveDeviceOwner({
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        ownerId: null,
        ownerType: 'user',
        userId,
        workspaceId: wsId,
      }),
    ).toEqual({ ownerId: wsId, ownerType: 'workspace' });
  });

  it('falls back to the user owner for a personal device', () => {
    expect(
      resolveDeviceOwner({
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        ownerId: null,
        ownerType: 'user',
        userId,
        workspaceId: null,
      }),
    ).toEqual({ ownerId: userId, ownerType: 'user' });

    expect(
      resolveDeviceOwner({
        identitySource: 'machine-id',
        ownerId: null,
        ownerType: 'user',
        userId,
        workspaceId: wsId,
      }),
    ).toEqual({ ownerId: userId, ownerType: 'user' });
  });
});

describe('DeviceWorkspaceBindingModel.upsertBinding', () => {
  it('binds a device with private visibility by default', async () => {
    const device = await insertDevice({ deviceId: 'dwb-bind-default' });

    const binding = await model.upsertBinding({
      deviceUuid: device.id,
      grantedBy: userId,
      workspaceId: wsId,
    });

    expect(binding).toMatchObject({
      deviceUuid: device.id,
      grantedBy: userId,
      revokedAt: null,
      visibility: 'private',
      workspaceId: wsId,
    });
    expect(binding.revision).toHaveLength(32);
  });

  it('updates the active binding on conflict and rotates its revision', async () => {
    const device = await insertDevice({ deviceId: 'dwb-bind-update' });
    const first = await model.upsertBinding({
      deviceUuid: device.id,
      grantedBy: userId,
      workspaceId: wsId,
    });

    const second = await model.upsertBinding({
      deviceUuid: device.id,
      displayName: 'Lab Mac',
      grantedBy: userId,
      legacyDeviceId: 'dwb-legacy-1',
      visibility: 'public',
      workspaceId: wsId,
    });

    expect(second.id).toBe(first.id);
    expect(second).toMatchObject({
      displayName: 'Lab Mac',
      legacyDeviceId: 'dwb-legacy-1',
      visibility: 'public',
    });
    expect(second.revision).not.toBe(first.revision);
  });

  it('rejects a device that does not exist', async () => {
    await expect(
      model.upsertBinding({
        deviceUuid: '00000000-0000-4000-8000-000000000000',
        grantedBy: userId,
        workspaceId: wsId,
      }),
    ).rejects.toThrow(/Canonical device not found/);
  });

  it('rejects a hidden coding-plan Brain device', async () => {
    const device = await insertDevice({
      deviceId: 'dwb-hidden-brain',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      metadata: { role: 'coding-plan-brain' },
    });

    await expect(
      model.upsertBinding({ deviceUuid: device.id, grantedBy: userId, workspaceId: wsId }),
    ).rejects.toBeInstanceOf(HiddenBrainBindingError);
  });

  it('locks a workspace-owned device to its owning workspace', async () => {
    const device = await insertDevice({
      deviceId: 'dwb-owned',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      workspaceId: wsId,
    });

    await expect(
      model.upsertBinding({ deviceUuid: device.id, grantedBy: userId, workspaceId: otherWsId }),
    ).rejects.toBeInstanceOf(WorkspaceOwnedDeviceExportError);

    await expect(
      model.upsertBinding({ deviceUuid: device.id, grantedBy: userId, workspaceId: wsId }),
    ).resolves.toMatchObject({ deviceUuid: device.id, workspaceId: wsId });
  });
});

describe('DeviceWorkspaceBindingModel policy updates', () => {
  it('updates visibility and display name on an active binding', async () => {
    const device = await insertDevice({ deviceId: 'dwb-policy' });
    const binding = await model.upsertBinding({
      deviceUuid: device.id,
      grantedBy: userId,
      workspaceId: wsId,
    });

    const updated = await model.updatePolicy(binding.id, {
      displayName: 'Renamed',
      visibility: 'public',
    });

    expect(updated).toMatchObject({ displayName: 'Renamed', visibility: 'public' });
    expect(updated?.revision).not.toBe(binding.revision);
    expect(await model.updatePolicy('00000000-0000-4000-8000-000000000000', {})).toBeUndefined();
  });

  it('revokes a binding once and refuses to revoke it again', async () => {
    const device = await insertDevice({ deviceId: 'dwb-revoke' });
    const binding = await model.upsertBinding({
      deviceUuid: device.id,
      grantedBy: userId,
      workspaceId: wsId,
    });

    const revoked = await model.revokeById(binding.id, userId);
    expect(revoked?.revokedAt).toBeTruthy();
    expect(revoked?.revokedBy).toBe(userId);
    expect(revoked?.revision).not.toBe(binding.revision);

    expect(await model.revokeById(binding.id, userId)).toBeUndefined();
    expect(await model.listForDevice(device.id)).toEqual([]);
  });

  it('revokes member-owned and private bindings but keeps a workspace-owned public device', async () => {
    const personalDevice = await insertDevice({ deviceId: 'dwb-personal' });
    const ownedDevice = await insertDevice({
      deviceId: 'dwb-ws-owned-public',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      workspaceId: wsId,
    });

    const personalBinding = await model.upsertBinding({
      deviceUuid: personalDevice.id,
      grantedBy: userId,
      workspaceId: wsId,
    });
    await model.upsertBinding({
      deviceUuid: ownedDevice.id,
      grantedBy: userId,
      visibility: 'public',
      workspaceId: wsId,
    });

    const revoked = await model.revokeMemberOwnedBindings(wsId, userId);

    expect(revoked.map((row) => row.id)).toEqual([personalBinding.id]);
    expect(await model.listForDevice(ownedDevice.id)).toHaveLength(1);
    // nothing left to revoke the second time
    expect(await model.revokeMemberOwnedBindings(wsId, userId)).toEqual([]);
  });
});

describe('DeviceWorkspaceBindingModel queries', () => {
  it('lists active bindings for a device across workspaces', async () => {
    const device = await insertDevice({ deviceId: 'dwb-list' });
    await model.upsertBinding({ deviceUuid: device.id, grantedBy: userId, workspaceId: wsId });
    await model.upsertBinding({ deviceUuid: device.id, grantedBy: userId, workspaceId: otherWsId });

    const rows = await model.listForDevice(device.id);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.workspaceId).sort()).toEqual([wsId, otherWsId].sort());
  });

  it('shows public bindings plus the viewer’s own private bindings, and hides Brain nodes', async () => {
    const publicDevice = await insertDevice({ deviceId: 'dwb-public' });
    const privateDevice = await insertDevice({ deviceId: 'dwb-private', userId: otherUserId });
    const hiddenBrain = await insertDevice({
      deviceId: 'dwb-brain-node',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
      metadata: { role: 'coding-plan-brain' },
    });

    await model.upsertBinding({
      deviceUuid: publicDevice.id,
      grantedBy: userId,
      visibility: 'public',
      workspaceId: wsId,
    });
    await model.upsertBinding({
      deviceUuid: privateDevice.id,
      grantedBy: otherUserId,
      workspaceId: wsId,
    });
    // Inserted directly: upsertBinding refuses hidden Brain devices, so seed the row.
    await serverDB.insert(deviceWorkspaceBindings).values({
      deviceUuid: hiddenBrain.id,
      grantedBy: userId,
      revision: 'seed-revision',
      visibility: 'public',
      workspaceId: wsId,
    });

    const ownerView = await model.listVisibleInWorkspace(wsId, userId);
    expect(ownerView.map(({ device }) => device.deviceId)).toEqual(['dwb-public']);

    const otherView = await model.listVisibleInWorkspace(wsId, otherUserId);
    expect(otherView.map(({ device }) => device.deviceId).sort()).toEqual([
      'dwb-private',
      'dwb-public',
    ]);
  });

  it('resolves an active binding by device id or by legacy device id', async () => {
    const device = await insertDevice({ deviceId: 'dwb-canonical' });
    await model.upsertBinding({
      deviceUuid: device.id,
      grantedBy: userId,
      legacyDeviceId: 'dwb-legacy-lookup',
      workspaceId: wsId,
    });

    const byDeviceId = await model.findActiveInWorkspace(wsId, 'dwb-canonical');
    expect(byDeviceId?.device.id).toBe(device.id);

    const byLegacyId = await model.findActiveInWorkspace(wsId, 'dwb-legacy-lookup');
    expect(byLegacyId?.device.id).toBe(device.id);

    expect(await model.findActiveInWorkspace(otherWsId, 'dwb-canonical')).toBeUndefined();
  });

  it('ignores a revoked binding when resolving a device', async () => {
    const device = await insertDevice({ deviceId: 'dwb-revoked-lookup' });
    const binding = await model.upsertBinding({
      deviceUuid: device.id,
      grantedBy: userId,
      workspaceId: wsId,
    });
    await model.revokeById(binding.id, userId);

    expect(await model.findActiveInWorkspace(wsId, 'dwb-revoked-lookup')).toBeUndefined();
    const rows = await serverDB
      .select()
      .from(deviceWorkspaceBindings)
      .where(eq(deviceWorkspaceBindings.id, binding.id));
    expect(rows[0]?.revokedAt).toBeTruthy();
  });
});
