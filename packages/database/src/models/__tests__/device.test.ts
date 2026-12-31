// @vitest-environment node
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, devices, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DeviceModel, WorkspaceDevicePrivateConflictError } from '../device';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'device-model-test-user-id';
const otherUserId = 'device-model-other-user';
const wsId = 'device-model-ws-1';
const deviceModel = new DeviceModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(devices).where(eq(devices.userId, userId));
});

const workspaceVisibilityRows = (): (typeof devices.$inferInsert)[] => [
  {
    deviceId: 'pub',
    identitySource: 'machine-id',
    userId: otherUserId,
    visibility: 'public',
    workspaceId: wsId,
  },
  {
    deviceId: 'mine-private',
    identitySource: 'machine-id',
    userId,
    visibility: 'private',
    workspaceId: wsId,
  },
  {
    deviceId: 'theirs-private',
    identitySource: 'machine-id',
    userId: otherUserId,
    visibility: 'private',
    workspaceId: wsId,
  },
];

const workspaceDeviceInput = (): Parameters<DeviceModel['registerWorkspaceDevice']>[0] => ({
  deviceId: 'wdev',
  identitySource: 'machine-id',
  workspaceId: wsId,
});

const publicWorkspaceDeviceInput = (): Parameters<DeviceModel['registerWorkspaceDevice']>[0] => ({
  deviceId: 'wdev',
  identitySource: 'machine-id',
  visibility: 'public',
  workspaceId: wsId,
});

describe('DeviceModel', () => {
  describe('updateDeviceInfo', () => {
    it('does not create missing devices', async () => {
      expect(
        await deviceModel.updateDeviceInfo('missing', { architecture: 'arm64' }),
      ).toBeUndefined();
      expect(await deviceModel.findByDeviceId('missing')).toBeUndefined();
    });

    it('does not update another user’s device', async () => {
      const other = new DeviceModel(serverDB, otherUserId);
      await other.register({ deviceId: 'other-device', identitySource: 'machine-id' });
      expect(
        await deviceModel.updateDeviceInfo('other-device', { architecture: 'arm64' }),
      ).toBeUndefined();
      expect((await other.findByDeviceId('other-device'))?.architecture).toBeNull();
    });

    it('updates reported metadata without changing user settings or identity', async () => {
      await deviceModel.register({ deviceId: 'info-device', identitySource: 'machine-id' });
      await deviceModel.update('info-device', {
        friendlyName: 'My device',
        defaultCwd: '/projects',
      });
      const updated = await deviceModel.updateDeviceInfo('info-device', {
        architecture: 'arm64',
        metadata: { appVersion: '2.0.0' },
      });
      expect(updated).toMatchObject({
        architecture: 'arm64',
        metadata: { appVersion: '2.0.0' },
        identitySource: 'machine-id',
        friendlyName: 'My device',
        defaultCwd: '/projects',
      });
    });
  });

  describe('register', () => {
    it('should insert a new device', async () => {
      const result = await deviceModel.register({
        architecture: 'arm64',
        deviceId: 'dev-1',
        hostname: 'My-Mac.local',
        identitySource: 'machine-id',
        metadata: { cliVersion: '1.2.3' },
        platform: 'darwin',
      });

      expect(result.id).toBeDefined();
      expect(result).toMatchObject({
        architecture: 'arm64',
        deviceId: 'dev-1',
        hostname: 'My-Mac.local',
        identitySource: 'machine-id',
        metadata: { cliVersion: '1.2.3' },
        platform: 'darwin',
        userId,
      });
    });

    it('should default architecture to NULL for older clients that omit it', async () => {
      const result = await deviceModel.register({
        deviceId: 'dev-noarch',
        identitySource: 'machine-id',
      });
      expect(result.architecture).toBeNull();
      expect(result.metadata).toBeNull();
    });

    it('backfills architecture without replacing existing machine metadata', async () => {
      await deviceModel.register({
        deviceId: 'dev-backfill',
        hostname: 'My-Mac',
        identitySource: 'machine-id',
        metadata: { appVersion: '2.0.0' },
        platform: 'darwin',
      });

      const device = await deviceModel.updateDeviceInfo('dev-backfill', { architecture: 'arm64' });

      expect(device).toMatchObject({
        architecture: 'arm64',
        hostname: 'My-Mac',
        metadata: { appVersion: '2.0.0' },
        platform: 'darwin',
      });
    });

    it('keeps the desktop and CLI versions when both clients register the same device', async () => {
      await deviceModel.register({
        deviceId: 'dev-shared',
        identitySource: 'machine-id',
        metadata: { appVersion: '2.0.0', node: '22.0.0' },
      });
      await deviceModel.register({
        deviceId: 'dev-shared',
        identitySource: 'machine-id',
        metadata: { cliVersion: '1.2.3', node: '24.0.0' },
      });
      await deviceModel.register({ deviceId: 'dev-shared', identitySource: 'machine-id' });

      expect((await deviceModel.findByDeviceId('dev-shared'))?.metadata).toEqual({
        appVersion: '2.0.0',
        cliVersion: '1.2.3',
        node: '24.0.0',
      });
    });

    it('keeps both client versions on a workspace enrollment', async () => {
      const mergeWsId = 'device-model-ws-metadata-merge';
      await serverDB
        .insert(workspaces)
        .values({ id: mergeWsId, name: 'WS', primaryOwnerId: userId, slug: mergeWsId });
      const model = new DeviceModel(serverDB, userId, mergeWsId);
      const base = {
        deviceId: 'ws-dev-shared',
        identitySource: 'machine-id',
        workspaceId: mergeWsId,
      };

      await model.registerWorkspaceDevice({ ...base, metadata: { appVersion: '2.0.0' } });
      const result = await model.registerWorkspaceDevice({
        ...base,
        metadata: { cliVersion: '1.2.3' },
      });

      expect(result.metadata).toEqual({ appVersion: '2.0.0', cliVersion: '1.2.3' });
    });

    it('propagates refreshed metadata and machine fields to workspace rows shared from this personal device', async () => {
      const syncWsId = 'device-model-ws-share-sync';
      await serverDB
        .insert(workspaces)
        .values({ id: syncWsId, name: 'Sync WS', primaryOwnerId: userId, slug: syncWsId });
      const wsModel = new DeviceModel(serverDB, userId, syncWsId);

      // Personal desktop registers, and a workspace row previously enrolled by an old CLI is linked to it.
      await deviceModel.register({
        architecture: 'arm64',
        deviceId: 'my-mac',
        hostname: 'mac.local',
        identitySource: 'machine-id',
        metadata: { appVersion: '2.3.8', node: '22.0.0' },
        platform: 'darwin',
      });
      await wsModel.registerWorkspaceDevice({
        architecture: 'arm64',
        deviceId: 'ws-my-mac',
        hostname: 'old-host',
        identitySource: 'machine-id',
        metadata: { cliVersion: '0.0.64', node: '24.21.0' },
        platform: 'darwin',
        sharedFromDeviceId: 'my-mac',
        workspaceId: syncWsId,
      });
      // An unlinked workspace device must stay untouched.
      await wsModel.registerWorkspaceDevice({
        deviceId: 'ws-other',
        identitySource: 'machine-id',
        metadata: { cliVersion: '0.0.60' },
        workspaceId: syncWsId,
      });

      // Desktop upgrades and re-registers its personal row.
      await deviceModel.register({
        architecture: 'arm64',
        deviceId: 'my-mac',
        hostname: 'mac-v2.local',
        identitySource: 'machine-id',
        metadata: { appVersion: '2.3.12', electron: '35.0.0' },
        platform: 'darwin',
      });

      const synced = await wsModel.findWorkspaceDeviceById('ws-my-mac');
      expect(synced).toMatchObject({
        architecture: 'arm64',
        hostname: 'mac-v2.local',
        metadata: {
          appVersion: '2.3.12',
          cliVersion: '0.0.64',
          electron: '35.0.0',
          node: '24.21.0',
        },
        platform: 'darwin',
      });
      expect((await wsModel.findWorkspaceDeviceById('ws-other'))?.metadata).toEqual({
        cliVersion: '0.0.60',
      });

      // Backfilling personal device info also propagates to the shared twin.
      await deviceModel.updateDeviceInfo('my-mac', {
        metadata: { appVersion: '2.3.13', terminal: '1' },
      });
      expect((await wsModel.findWorkspaceDeviceById('ws-my-mac'))?.metadata).toEqual({
        appVersion: '2.3.13',
        cliVersion: '0.0.64',
        electron: '35.0.0',
        node: '24.21.0',
        terminal: '1',
      });
    });

    it('should upsert on (userId, deviceId) and refresh machine fields', async () => {
      await deviceModel.register({
        architecture: 'x64',
        deviceId: 'dev-1',
        hostname: 'old-host',
        identitySource: 'fallback',
        platform: 'linux',
      });

      await deviceModel.register({
        architecture: 'arm64',
        deviceId: 'dev-1',
        hostname: 'new-host',
        identitySource: 'machine-id',
        metadata: { appVersion: '2.0.0' },
        platform: 'darwin',
      });

      const rows = await serverDB.query.devices.findMany({
        where: and(eq(devices.userId, userId), eq(devices.deviceId, 'dev-1')),
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        architecture: 'arm64',
        hostname: 'new-host',
        identitySource: 'machine-id',
        metadata: { appVersion: '2.0.0' },
        platform: 'darwin',
      });
    });

    it('should NOT overwrite user-owned fields on re-register', async () => {
      await deviceModel.register({
        deviceId: 'dev-1',
        hostname: 'host',
        identitySource: 'machine-id',
        platform: 'darwin',
      });
      await deviceModel.update('dev-1', {
        defaultCwd: '/Users/me/work',
        friendlyName: 'My Work Mac',
        workingDirs: [{ path: '/Users/me/work' }, { path: '/Users/me/tmp', repoType: 'github' }],
      });

      // Re-register (e.g. user logs in again / reconnects)
      await deviceModel.register({
        deviceId: 'dev-1',
        hostname: 'host',
        identitySource: 'machine-id',
        platform: 'darwin',
      });

      const row = await deviceModel.findByDeviceId('dev-1');
      expect(row).toMatchObject({
        defaultCwd: '/Users/me/work',
        friendlyName: 'My Work Mac',
        workingDirs: [{ path: '/Users/me/work' }, { path: '/Users/me/tmp', repoType: 'github' }],
      });
    });
  });

  describe('query', () => {
    it('should return only the current user devices, newest lastSeen first', async () => {
      await deviceModel.register({ deviceId: 'dev-old', identitySource: 'machine-id' });
      await deviceModel.register({ deviceId: 'dev-new', identitySource: 'machine-id' });
      // The in-memory test DB may assign both inserts the same millisecond.
      // Pin distinct timestamps so this ordering assertion is deterministic.
      await serverDB
        .update(devices)
        .set({ lastSeenAt: new Date('2026-01-01T00:00:00.000Z') })
        .where(eq(devices.deviceId, 'dev-old'));
      await serverDB
        .update(devices)
        .set({ lastSeenAt: new Date('2026-01-02T00:00:00.000Z') })
        .where(eq(devices.deviceId, 'dev-new'));
      // a device owned by another user must not leak
      await new DeviceModel(serverDB, 'device-model-other-user').register({
        deviceId: 'other-dev',
        identitySource: 'machine-id',
      });

      const list = await deviceModel.query();
      expect(list.map((d) => d.deviceId)).toEqual(['dev-new', 'dev-old']);
    });
  });

  describe('workspace devices', () => {
    beforeEach(async () => {
      await serverDB
        .insert(workspaces)
        .values({ id: wsId, name: 'WS 1', primaryOwnerId: userId, slug: 'device-model-ws-1-slug' });
    });

    it('queryPersonal excludes workspace-enrolled rows', async () => {
      await deviceModel.register({ deviceId: 'p1', identitySource: 'machine-id' });
      // an admin-enrolled workspace device owned by this user
      await serverDB
        .insert(devices)
        .values({ deviceId: 'w1', identitySource: 'machine-id', userId, workspaceId: wsId });

      const personal = await deviceModel.queryPersonal();
      expect(personal.map((d) => d.deviceId)).toEqual(['p1']);
    });

    it('detects whether a workspace device is referenced by a fixed agent', async () => {
      await serverDB.insert(devices).values({
        deviceId: 'fixed-device',
        identitySource: 'machine-id',
        userId,
        visibility: 'public',
        workspaceId: wsId,
      });
      await serverDB.insert(agents).values({
        agencyConfig: {
          boundDeviceId: 'fixed-device',
          executionTargetSelectionPolicy: 'fixed',
          executionTarget: 'device',
        },
        id: 'fixed-agent',
        title: 'Fixed agent',
        userId,
        workspaceId: wsId,
      });

      const wsModel = new DeviceModel(serverDB, userId, wsId);
      expect(await wsModel.hasFixedAgentBinding('fixed-device')).toBe(true);
      expect(await wsModel.hasFixedAgentBinding('other-device')).toBe(false);
      expect(await deviceModel.hasFixedAgentBinding('fixed-device')).toBe(false);
    });

    it('ignores a private agent that still carries a fixed device binding', async () => {
      await serverDB.insert(agents).values({
        agencyConfig: {
          boundDeviceId: 'private-agent-device',
          executionTarget: 'device',
          executionTargetSelectionPolicy: 'fixed',
        },
        id: 'private-fixed-agent',
        title: 'Private fixed agent',
        userId,
        visibility: 'private',
        workspaceId: wsId,
      });

      const wsModel = new DeviceModel(serverDB, userId, wsId);
      expect(await wsModel.hasFixedAgentBinding('private-agent-device')).toBe(false);
    });

    it('lists the fixed public agents pinning a device and ignores private or member-choice agents', async () => {
      const fixedConfig = {
        boundDeviceId: 'pinned-device',
        executionTarget: 'device' as const,
        executionTargetSelectionPolicy: 'fixed' as const,
      };
      await serverDB.insert(agents).values([
        {
          agencyConfig: fixedConfig,
          id: 'own-public',
          title: 'Own public',
          userId,
          workspaceId: wsId,
        },
        {
          agencyConfig: fixedConfig,
          id: 'own-private',
          title: 'Own private',
          userId,
          visibility: 'private',
          workspaceId: wsId,
        },
        {
          agencyConfig: fixedConfig,
          id: 'teammate-public',
          title: 'Teammate public',
          userId: otherUserId,
          workspaceId: wsId,
        },
        {
          agencyConfig: fixedConfig,
          id: 'teammate-private',
          title: 'Teammate private',
          userId: otherUserId,
          visibility: 'private',
          workspaceId: wsId,
        },
        {
          // member-choice agent on the same device does not pin it
          agencyConfig: { ...fixedConfig, executionTargetSelectionPolicy: 'member' as const },
          id: 'member-choice',
          title: 'Member choice',
          userId,
          workspaceId: wsId,
        },
      ]);

      const wsModel = new DeviceModel(serverDB, userId, wsId);
      const result = await wsModel.listFixedAgentBindings('pinned-device');

      expect(result.agents.map((agent) => agent.id).sort()).toEqual([
        'own-public',
        'teammate-public',
      ]);
      expect(result.hiddenCount).toBe(0);
      expect(await wsModel.listFixedAgentBindings('other-device')).toEqual({
        agents: [],
        hiddenCount: 0,
      });
      expect(await deviceModel.listFixedAgentBindings('pinned-device')).toEqual({
        agents: [],
        hiddenCount: 0,
      });
    });

    it('names each pinning agent creator and lets only its creator or the primary owner unbind it', async () => {
      await serverDB
        .update(users)
        .set({ avatar: 'teammate.png', fullName: 'Teammate Name', username: 'teammate' })
        .where(eq(users.id, otherUserId));
      const fixedConfig = {
        boundDeviceId: 'pinned-device',
        executionTarget: 'device' as const,
        executionTargetSelectionPolicy: 'fixed' as const,
      };
      await serverDB.insert(agents).values([
        { agencyConfig: fixedConfig, id: 'own-public', title: 'Own', userId, workspaceId: wsId },
        {
          agencyConfig: fixedConfig,
          id: 'teammate-public',
          title: 'Teammate',
          userId: otherUserId,
          workspaceId: wsId,
        },
      ]);

      // `userId` is the workspace primary owner: may unbind a teammate's agent too.
      const asOwner = await new DeviceModel(serverDB, userId, wsId).listFixedAgentBindings(
        'pinned-device',
      );
      const byId = Object.fromEntries(asOwner.agents.map((agent) => [agent.id, agent]));
      expect(byId['own-public']).toMatchObject({ canUnbind: true, creator: { userId } });
      expect(byId['teammate-public']).toMatchObject({
        canUnbind: true,
        creator: {
          avatar: 'teammate.png',
          fullName: 'Teammate Name',
          userId: otherUserId,
          username: 'teammate',
        },
      });

      // The teammate is neither the primary owner nor the creator of `own-public`.
      const asTeammate = await new DeviceModel(serverDB, otherUserId, wsId).listFixedAgentBindings(
        'pinned-device',
      );
      const teammateView = Object.fromEntries(
        asTeammate.agents.map((agent) => [agent.id, agent.canUnbind]),
      );
      expect(teammateView).toEqual({ 'own-public': false, 'teammate-public': true });
    });

    it('ignores a stale device id on a fixed non-device target', async () => {
      await serverDB.insert(agents).values({
        agencyConfig: {
          boundDeviceId: 'stale-device',
          executionTarget: 'sandbox',
          executionTargetSelectionPolicy: 'fixed',
        },
        id: 'fixed-sandbox-agent',
        title: 'Fixed sandbox agent',
        userId,
        workspaceId: wsId,
      });

      const wsModel = new DeviceModel(serverDB, userId, wsId);
      expect(await wsModel.hasFixedAgentBinding('stale-device')).toBe(false);
    });

    it('queryWorkspaceDevices returns every enrolled device (any owner), scoped to the workspace', async () => {
      // enrolled by two different admins into the same workspace (public —
      // another member's default-private enrollment is covered by the
      // visibility suite below)
      await serverDB.insert(devices).values([
        { deviceId: 'w1', identitySource: 'machine-id', userId, workspaceId: wsId },
        {
          deviceId: 'w2',
          identitySource: 'machine-id',
          userId: otherUserId,
          visibility: 'public',
          workspaceId: wsId,
        },
      ]);
      // a personal device must not appear
      await deviceModel.register({ deviceId: 'p1', identitySource: 'machine-id' });

      const wsModel = new DeviceModel(serverDB, userId, wsId);
      const ids = (await wsModel.queryWorkspaceDevices()).map((d) => d.deviceId).sort();
      expect(ids).toEqual(['w1', 'w2']);
    });

    it('findPersonalByDeviceId never resolves to a workspace enrollment', async () => {
      await serverDB.insert(devices).values([
        { deviceId: 'both', identitySource: 'machine-id', userId, workspaceId: wsId },
        { deviceId: 'both', identitySource: 'machine-id', userId },
        { deviceId: 'ws-only', identitySource: 'machine-id', userId, workspaceId: wsId },
        { deviceId: 'theirs', identitySource: 'machine-id', userId: otherUserId },
      ]);

      expect(await deviceModel.findPersonalByDeviceId('both')).toMatchObject({
        deviceId: 'both',
        workspaceId: null,
      });
      expect(await deviceModel.findPersonalByDeviceId('ws-only')).toBeUndefined();
      expect(await deviceModel.findPersonalByDeviceId('theirs')).toBeUndefined();
    });

    it('queryWorkspaceDevices returns [] without workspace context', async () => {
      await serverDB
        .insert(devices)
        .values({ deviceId: 'w1', identitySource: 'machine-id', userId, workspaceId: wsId });
      expect(await deviceModel.queryWorkspaceDevices()).toEqual([]);
    });

    it('dedupes a machine enrolled into one workspace by different admins to a single row', async () => {
      // admin A enrolls machine "wdev" into the workspace (public — a
      // cross-user collision with a PRIVATE row fails closed, covered in the
      // visibility suite below)
      await new DeviceModel(serverDB, userId, wsId).registerWorkspaceDevice({
        deviceId: 'wdev',
        hostname: 'A-host',
        identitySource: 'machine-id',
        visibility: 'public',
        workspaceId: wsId,
      });
      // admin B enrolls the SAME machine (same deviceId) into the SAME workspace
      await new DeviceModel(serverDB, otherUserId, wsId).registerWorkspaceDevice({
        deviceId: 'wdev',
        hostname: 'B-host',
        identitySource: 'machine-id',
        workspaceId: wsId,
      });

      const rows = (await new DeviceModel(serverDB, userId, wsId).queryWorkspaceDevices()).filter(
        (d) => d.deviceId === 'wdev',
      );
      // one row, not two — (workspace_id, device_id) is unique
      expect(rows).toHaveLength(1);
      // the original enroller is preserved; only machine fields are refreshed
      expect(rows[0].userId).toBe(userId);
      expect(rows[0].hostname).toBe('B-host');
    });

    describe('visibility (private workspace devices)', () => {
      it('queryWorkspaceDevices returns public rows plus only MY private rows', async () => {
        await serverDB.insert(devices).values(workspaceVisibilityRows());

        const ids = (await new DeviceModel(serverDB, userId, wsId).queryWorkspaceDevices())
          .map((d) => d.deviceId)
          .sort();
        expect(ids).toEqual(['mine-private', 'pub']);
      });

      it('queryWorkspaceHiddenDeviceIds returns only other members private device ids', async () => {
        await serverDB.insert(devices).values(workspaceVisibilityRows());

        const hidden = await new DeviceModel(
          serverDB,
          userId,
          wsId,
        ).queryWorkspaceHiddenDeviceIds();
        expect(hidden).toEqual(['theirs-private']);
        expect(await deviceModel.queryWorkspaceHiddenDeviceIds()).toEqual([]);
      });

      it('findWorkspaceDeviceById fails closed on another member private device', async () => {
        await serverDB.insert(devices).values({
          deviceId: 'theirs-private',
          identitySource: 'machine-id',
          userId: otherUserId,
          visibility: 'private',
          workspaceId: wsId,
        });

        expect(
          await new DeviceModel(serverDB, userId, wsId).findWorkspaceDeviceById('theirs-private'),
        ).toBeUndefined();
        // the enroller still resolves their own private device
        expect(
          (
            await new DeviceModel(serverDB, otherUserId, wsId).findWorkspaceDeviceById(
              'theirs-private',
            )
          )?.deviceId,
        ).toBe('theirs-private');
      });

      it('registerWorkspaceDevice defaults to private and preserves visibility on same-member re-enroll', async () => {
        const wsModel = new DeviceModel(serverDB, userId, wsId);
        const created = await wsModel.registerWorkspaceDevice(workspaceDeviceInput());
        expect(created?.visibility).toBe('private');

        await wsModel.setWorkspaceDeviceVisibility('wdev', 'public');
        // same member re-enrolls (e.g. reconnect) — their private/public choice
        // must survive
        const reenrolled = await wsModel.registerWorkspaceDevice(workspaceDeviceInput());
        expect(reenrolled?.visibility).toBe('public');
        expect(reenrolled?.userId).toBe(userId);
      });

      it('registerWorkspaceDevice honors an explicit public choice on re-enroll', async () => {
        const wsModel = new DeviceModel(serverDB, userId, wsId);
        await wsModel.registerWorkspaceDevice(workspaceDeviceInput());

        // `lh connect --workspace … --public` on an existing private enrollment
        // must promote it — an ignored explicit flag would be a silent no-op
        const promoted = await wsModel.registerWorkspaceDevice(publicWorkspaceDeviceInput());
        expect(promoted?.visibility).toBe('public');
      });

      it('overwriteSharedWorkspaceDevice applies visibility and links the personal twin', async () => {
        const wsModel = new DeviceModel(serverDB, userId, wsId);
        // pre-existing direct CLI enrollment: public, no share link, stale CLI metadata
        await wsModel.registerWorkspaceDevice({
          ...publicWorkspaceDeviceInput(),
          metadata: { cliVersion: '0.0.64', node: '24.21.0' },
        });

        // a plain re-share upsert would preserve 'public' — the confirmed
        // overwrite must apply the explicit choice, link the personal row, and
        // merge the personal desktop metadata instead of leaving only cliVersion
        const row = await wsModel.overwriteSharedWorkspaceDevice('wdev', {
          architecture: 'arm64',
          hostname: 'mac.local',
          metadata: { appVersion: '2.3.12', electron: '35.0.0' },
          platform: 'darwin',
          sharedFromDeviceId: 'my-personal',
          visibility: 'private',
        });
        expect(row?.visibility).toBe('private');
        expect(row?.sharedFromDeviceId).toBe('my-personal');
        expect(row?.userId).toBe(userId);
        expect(row?.architecture).toBe('arm64');
        expect(row?.hostname).toBe('mac.local');
        expect(row?.platform).toBe('darwin');
        expect(row?.metadata).toEqual({
          appVersion: '2.3.12',
          cliVersion: '0.0.64',
          electron: '35.0.0',
          node: '24.21.0',
        });
      });

      it('overwriteSharedWorkspaceDevice transfers ownership to the sharer on cross-user overwrite', async () => {
        // another member originally enrolled the machine directly via CLI
        await new DeviceModel(serverDB, otherUserId, wsId).registerWorkspaceDevice(
          publicWorkspaceDeviceInput(),
        );

        // the sharer (e.g. a workspace owner) confirms overwriting it as a
        // share from their personal device — the row must follow the sharer,
        // or their share list / revoke UI can never surface it
        const sharer = new DeviceModel(serverDB, userId, wsId);
        const row = await sharer.overwriteSharedWorkspaceDevice('wdev', {
          sharedFromDeviceId: 'my-personal',
          visibility: 'private',
        });
        expect(row?.userId).toBe(userId);

        const sharerShares = await sharer.querySharedWorkspaceDevices();
        expect(sharerShares.map((s) => s.deviceId)).toContain('wdev');
        const enrollerShares = await new DeviceModel(
          serverDB,
          otherUserId,
          wsId,
        ).querySharedWorkspaceDevices();
        expect(enrollerShares.map((s) => s.deviceId)).not.toContain('wdev');
      });

      it('a DIFFERENT member colliding with a private enrollment fails closed', async () => {
        await new DeviceModel(serverDB, userId, wsId).registerWorkspaceDevice({
          deviceId: 'wdev',
          identitySource: 'machine-id',
          visibility: 'private',
          workspaceId: wsId,
        });

        // deviceId is client-supplied — the server can't prove this is the same
        // physical machine, so the collision must not publish (or otherwise
        // mutate) the enroller's private row.
        await expect(
          new DeviceModel(serverDB, otherUserId, wsId).registerWorkspaceDevice(
            workspaceDeviceInput(),
          ),
        ).rejects.toThrow(WorkspaceDevicePrivateConflictError);

        // the enroller's row is untouched
        const row = await new DeviceModel(serverDB, userId, wsId).findWorkspaceDeviceById('wdev');
        expect(row?.visibility).toBe('private');
        expect(row?.userId).toBe(userId);
      });

      it('a DIFFERENT member re-enrolling a PUBLIC machine refreshes it without demoting', async () => {
        await new DeviceModel(serverDB, userId, wsId).registerWorkspaceDevice(
          publicWorkspaceDeviceInput(),
        );

        // legit shared-infra flow: second member re-enrolls the shared box
        const row = await new DeviceModel(serverDB, otherUserId, wsId).registerWorkspaceDevice(
          workspaceDeviceInput(),
        );
        expect(row?.visibility).toBe('public');
        // the original enroller is preserved
        expect(row?.userId).toBe(userId);
      });

      it('querySharedWorkspaceDevices returns only my shared-from-personal rows', async () => {
        await serverDB.insert(devices).values([
          // shared from my personal device — returned
          {
            deviceId: 'ws-twin',
            identitySource: 'machine-id',
            sharedFromDeviceId: 'my-personal',
            userId,
            visibility: 'private',
            workspaceId: wsId,
          },
          // my direct CLI enrollment (no share link) — excluded
          {
            deviceId: 'cli-enrolled',
            identitySource: 'machine-id',
            userId,
            visibility: 'public',
            workspaceId: wsId,
          },
          // someone else's share — excluded
          {
            deviceId: 'their-twin',
            identitySource: 'machine-id',
            sharedFromDeviceId: 'their-personal',
            userId: otherUserId,
            visibility: 'private',
            workspaceId: wsId,
          },
        ]);

        const shares = await new DeviceModel(serverDB, userId, wsId).querySharedWorkspaceDevices();
        expect(shares).toHaveLength(1);
        expect(shares[0]).toMatchObject({
          deviceId: 'ws-twin',
          sharedFromDeviceId: 'my-personal',
          visibility: 'private',
          workspaceId: wsId,
        });
      });

      it('setWorkspaceDeviceVisibility toggles both directions', async () => {
        const wsModel = new DeviceModel(serverDB, userId, wsId);
        await wsModel.registerWorkspaceDevice({
          deviceId: 'wdev',
          identitySource: 'machine-id',
          visibility: 'private',
          workspaceId: wsId,
        });

        const published = await wsModel.setWorkspaceDeviceVisibility('wdev', 'public');
        expect(published?.visibility).toBe('public');

        const demoted = await wsModel.setWorkspaceDeviceVisibility('wdev', 'private');
        expect(demoted?.visibility).toBe('private');
      });
    });

    it('findWorkspaceDeviceById is scoped to the workspace', async () => {
      await serverDB
        .insert(devices)
        .values({ deviceId: 'w1', identitySource: 'machine-id', userId, workspaceId: wsId });
      const wsModel = new DeviceModel(serverDB, userId, wsId);
      expect((await wsModel.findWorkspaceDeviceById('w1'))?.deviceId).toBe('w1');
      // a non-workspace model never resolves it
      expect(await deviceModel.findWorkspaceDeviceById('w1')).toBeUndefined();
    });
  });

  describe('markSeen', () => {
    const registeredAt = new Date('2026-01-01T00:00:00.000Z');
    const seenAt = new Date('2026-03-01T00:00:00.000Z');
    const windowMs = 5 * 60_000;
    /** The refresh cutoff the server passes alongside `at`. */
    const staleBefore = (at: Date) => new Date(at.getTime() - windowMs);

    const insertRows = async (rows: (typeof devices.$inferInsert)[]) =>
      serverDB
        .insert(devices)
        .values(rows.map((row) => ({ ...row, lastSeenAt: registeredAt, updatedAt: registeredAt })))
        .returning();

    const lastSeenOf = async (id: string) =>
      (await serverDB.query.devices.findFirst({ where: eq(devices.id, id) }))?.lastSeenAt;

    it('stamps the given rows without touching updatedAt', async () => {
      const [row] = await insertRows([{ deviceId: 'p1', identitySource: 'machine-id', userId }]);

      await deviceModel.markSeen([row.id], seenAt, staleBefore(seenAt));

      const stored = await serverDB.query.devices.findFirst({ where: eq(devices.id, row.id) });
      expect(stored?.lastSeenAt).toEqual(seenAt);
      expect(stored?.updatedAt).toEqual(registeredAt);
    });

    it('does nothing when the gateway reports no row online', async () => {
      const [row] = await insertRows([{ deviceId: 'p1', identitySource: 'machine-id', userId }]);

      await deviceModel.markSeen([], seenAt, staleBefore(seenAt));

      expect(await lastSeenOf(row.id)).toEqual(registeredAt);
    });

    it('never moves lastSeenAt backwards', async () => {
      const [row] = await insertRows([{ deviceId: 'p1', identitySource: 'machine-id', userId }]);
      await deviceModel.markSeen([row.id], seenAt, staleBefore(seenAt));

      await deviceModel.markSeen([row.id], registeredAt, staleBefore(registeredAt));

      expect(await lastSeenOf(row.id)).toEqual(seenAt);
    });

    /**
     * @example Several tabs polling one shared workspace device all see the same stale
     * snapshot; only the first write lands in that refresh window.
     */
    it('writes a row once per refresh window when stale reads race', async () => {
      // Before: the UPDATE only required the stored stamp to precede each read's own
      // `seenAt`, so every concurrent read with a later clock rewrote the row.
      const [row] = await insertRows([{ deviceId: 'p1', identitySource: 'machine-id', userId }]);
      const secondRead = new Date(seenAt.getTime() + 1000);

      await deviceModel.markSeen([row.id], seenAt, staleBefore(seenAt));
      await deviceModel.markSeen([row.id], secondRead, staleBefore(secondRead));

      expect(await lastSeenOf(row.id)).toEqual(seenAt);
    });

    it('leaves rows the caller cannot read untouched', async () => {
      await serverDB
        .insert(workspaces)
        .values({ id: wsId, name: 'WS 1', primaryOwnerId: userId, slug: 'device-model-ws-1-slug' });
      const rows = await insertRows([
        { deviceId: 'theirs', identitySource: 'machine-id', userId: otherUserId },
        ...workspaceVisibilityRows(),
      ]);
      const idOf = (deviceId: string) => rows.find((row) => row.deviceId === deviceId)!.id;

      await new DeviceModel(serverDB, userId, wsId).markSeen(
        rows.map((row) => row.id),
        seenAt,
        staleBefore(seenAt),
      );

      expect(await lastSeenOf(idOf('pub'))).toEqual(seenAt);
      expect(await lastSeenOf(idOf('mine-private'))).toEqual(seenAt);
      expect(await lastSeenOf(idOf('theirs-private'))).toEqual(registeredAt);
      expect(await lastSeenOf(idOf('theirs'))).toEqual(registeredAt);
    });
  });

  describe('update', () => {
    it('should update user-editable fields', async () => {
      await deviceModel.register({ deviceId: 'dev-1', identitySource: 'machine-id' });

      await deviceModel.update('dev-1', { friendlyName: 'Renamed' });

      const row = await deviceModel.findByDeviceId('dev-1');
      expect(row?.friendlyName).toBe('Renamed');
    });

    it('should not affect another user device with the same deviceId', async () => {
      await deviceModel.register({ deviceId: 'shared-id', identitySource: 'machine-id' });
      const other = new DeviceModel(serverDB, 'device-model-other-user');
      await other.register({ deviceId: 'shared-id', identitySource: 'machine-id' });

      await deviceModel.update('shared-id', { friendlyName: 'Mine' });

      const otherRow = await other.findByDeviceId('shared-id');
      expect(otherRow?.friendlyName).toBeNull();
    });
  });

  describe('delete', () => {
    it('should remove the row', async () => {
      await deviceModel.register({ deviceId: 'dev-1', identitySource: 'machine-id' });

      const removed = await deviceModel.delete('dev-1');

      expect(removed).toHaveLength(1);
      expect(removed[0]).toMatchObject({ deviceId: 'dev-1', identitySource: 'machine-id', userId });
      const row = await deviceModel.findByDeviceId('dev-1');
      expect(row).toBeUndefined();
    });

    it('should return nothing when no row matches', async () => {
      await expect(deviceModel.delete('missing-device')).resolves.toEqual([]);
    });

    it('should keep a workspace device the user enrolled under the same deviceId', async () => {
      const deleteWsId = 'device-model-ws-delete';
      await serverDB
        .insert(workspaces)
        .values({ id: deleteWsId, name: 'WS', primaryOwnerId: userId, slug: deleteWsId });
      await deviceModel.register({ deviceId: 'both', identitySource: 'machine-id' });
      await serverDB.insert(devices).values({
        deviceId: 'both',
        identitySource: 'machine-id',
        userId,
        workspaceId: deleteWsId,
      });

      const removed = await deviceModel.delete('both');

      expect(removed).toHaveLength(1);
      expect(removed[0].workspaceId).toBeNull();
      const workspaceRows = await serverDB
        .select()
        .from(devices)
        .where(eq(devices.workspaceId, deleteWsId));
      expect(workspaceRows.map((row) => row.deviceId)).toEqual(['both']);
    });
  });

  describe('mutateWorkspaceDeviceWorkingDirs', () => {
    const dirsWsId = 'device-model-ws-working-dirs';

    const enroll = async () => {
      await serverDB
        .insert(workspaces)
        .values({ id: dirsWsId, name: 'WS', primaryOwnerId: userId, slug: dirsWsId });
      const enroller = new DeviceModel(serverDB, otherUserId, dirsWsId);
      await enroller.registerWorkspaceDevice({
        deviceId: 'ws-dirs-dev',
        identitySource: 'machine-id',
        workspaceId: dirsWsId,
      });
      await enroller.updateWorkspaceDevice('ws-dirs-dev', { workingDirs: [{ path: '/a' }] });
    };

    const storedDirs = async () =>
      (
        await serverDB.query.devices.findFirst({
          where: and(eq(devices.workspaceId, dirsWsId), eq(devices.deviceId, 'ws-dirs-dev')),
        })
      )?.workingDirs;

    afterEach(async () => {
      await serverDB.delete(devices).where(eq(devices.workspaceId, dirsWsId));
      await serverDB.delete(workspaces).where(eq(workspaces.id, dirsWsId));
    });

    it("edits another member's workspace device row in place", async () => {
      await enroll();
      const member = new DeviceModel(serverDB, userId, dirsWsId);

      const next = await member.mutateWorkspaceDeviceWorkingDirs('ws-dirs-dev', (dirs) => [
        { path: '/b' },
        ...dirs,
      ]);

      expect(next).toEqual([{ path: '/b' }, { path: '/a' }]);
      expect(await storedDirs()).toEqual([{ path: '/b' }, { path: '/a' }]);
    });

    it('keeps both entries when two members add concurrently', async () => {
      await enroll();
      const add = (path: string) =>
        new DeviceModel(serverDB, userId, dirsWsId).mutateWorkspaceDeviceWorkingDirs(
          'ws-dirs-dev',
          (dirs) => [{ path }, ...dirs],
        );

      await Promise.all([add('/x'), add('/y')]);

      expect((await storedDirs())?.map((d) => d.path).sort()).toEqual(['/a', '/x', '/y']);
    });

    it('returns undefined for a device outside the current workspace', async () => {
      await enroll();
      const outsider = new DeviceModel(serverDB, userId, 'device-model-other-ws');

      expect(
        await outsider.mutateWorkspaceDeviceWorkingDirs('ws-dirs-dev', () => []),
      ).toBeUndefined();
      expect(await storedDirs()).toEqual([{ path: '/a' }]);
    });
  });

  describe('mutatePersonalDeviceWorkingDirs', () => {
    const mutateWsId = 'device-model-ws-personal-dirs';

    afterEach(async () => {
      await serverDB.delete(devices).where(eq(devices.workspaceId, mutateWsId));
      await serverDB.delete(devices).where(eq(devices.userId, otherUserId));
      await serverDB.delete(workspaces).where(eq(workspaces.id, mutateWsId));
    });

    it('edits the stored personal list and keeps concurrent additions', async () => {
      await deviceModel.register({ deviceId: 'dev-dirs', identitySource: 'machine-id' });
      await deviceModel.update('dev-dirs', { workingDirs: [{ path: '/a' }] });
      const add = (path: string) =>
        deviceModel.mutatePersonalDeviceWorkingDirs('dev-dirs', (dirs) => [{ path }, ...dirs]);

      await Promise.all([add('/x'), add('/y')]);

      const row = await deviceModel.findPersonalByDeviceId('dev-dirs');
      expect(row?.workingDirs?.map((d) => d.path).sort()).toEqual(['/a', '/x', '/y']);
    });

    it("leaves the user's workspace row and other users' rows alone", async () => {
      await serverDB
        .insert(workspaces)
        .values({ id: mutateWsId, name: 'WS', primaryOwnerId: userId, slug: mutateWsId });
      await serverDB.insert(devices).values({
        deviceId: 'shared',
        identitySource: 'machine-id',
        userId,
        workingDirs: [{ path: '/ws' }],
        workspaceId: mutateWsId,
      });
      const other = new DeviceModel(serverDB, otherUserId);
      await other.register({ deviceId: 'shared', identitySource: 'machine-id' });

      expect(
        await deviceModel.mutatePersonalDeviceWorkingDirs('shared', () => [{ path: '/p' }]),
      ).toBeUndefined();

      const [wsRow] = await serverDB
        .select()
        .from(devices)
        .where(eq(devices.workspaceId, mutateWsId));
      expect(wsRow.workingDirs).toEqual([{ path: '/ws' }]);
      expect((await other.findPersonalByDeviceId('shared'))?.workingDirs ?? []).toEqual([]);
    });
  });
});
