// @vitest-environment node
import { generateKeyPairSync, randomUUID } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import { devices, topics, users, workspaceMembers, workspaces } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import type { OwnedWorktree } from '@lobechat/types';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateOIDCJWT } from '@/libs/oidc-provider/jwt';
import {
  signManagedDeviceToken,
  signUserJWT,
  signWorkspaceDeviceToken,
} from '@/libs/trpc/utils/internalJwt';

import app from '../../index';

const mock = vi.hoisted(() => ({
  authEnv: { INTERNAL_JWT_EXPIRATION: '30s', JWKS_KEY: '' },
  cleanup: vi.fn(),
}));
vi.mock('@/envs/auth', () => ({ authEnv: mock.authEnv }));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { cleanupOwnedWorktree: mock.cleanup },
}));
vi.mock('@/database/core/web-server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getServerDB: async () => db,
}));

let db: LobeChatDatabase;
const userId = randomUUID();
const otherUserId = randomUUID();
const workspaceId = randomUUID();
const managedId = 'fixture-managed-device';
const otherDeviceId = 'fixture-other-device';
const topicIds: string[] = [];

const post = (token: string | null, body?: unknown) =>
  app.request('/api/device/managed/drain-worktree-cleanups', {
    ...(body !== undefined && { body: JSON.stringify(body) }),
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    method: 'POST',
  });

const managedToken = async (deviceId = managedId, ws?: string) =>
  (
    await signManagedDeviceToken({
      deviceId,
      expiresIn: 300,
      sub: ws ?? userId,
      workspaceId: ws,
    })
  ).token;

/** An archived topic whose worktree cleanup waits for `deviceId` to come back online. */
const waiting = async (
  deviceId: string,
  scope: { userId?: string; workspaceId?: string } = {},
): Promise<string> => {
  const id = `wt-${randomUUID()}`;
  topicIds.push(id);
  const entry: OwnedWorktree = {
    cleanup: { at: new Date().toISOString(), state: 'pending', trigger: 'archived' },
    createdAt: new Date().toISOString(),
    deviceId,
    path: `/fixture/worktrees/${id}`,
    sourcePath: '/fixture/repo',
  };
  await db.insert(topics).values({
    id,
    metadata: { ownedWorktrees: [entry] },
    status: 'archived',
    userId: scope.userId ?? userId,
    workspaceId: scope.workspaceId ?? null,
  });
  return id;
};

const stateOf = async (id: string) => {
  const [row] = await db.select().from(topics).where(eq(topics.id, id));
  return row?.metadata?.ownedWorktrees?.[0]?.cleanup?.state;
};

/** The drain runs after the response; wait until it wrote its answers. */
const drained = (ids: string[]) =>
  vi.waitFor(async () => {
    for (const id of ids) expect(await stateOf(id)).toBe('removed');
  });

describe('POST /api/device/managed/drain-worktree-cleanups', () => {
  beforeAll(async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    mock.authEnv.JWKS_KEY = JSON.stringify({
      keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'fixture' }],
    });
    db = await getTestDB();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mock.cleanup.mockResolvedValue({ outcome: 'removed' });
    await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Fixture', primaryOwnerId: userId, slug: workspaceId });
    await db.insert(workspaceMembers).values([
      { userId, workspaceId },
      { userId: otherUserId, workspaceId },
    ]);
    await db.insert(devices).values([
      { deviceId: managedId, identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, userId },
      // Another device of the same user, and the same id under another user.
      { deviceId: otherDeviceId, identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, userId },
      {
        deviceId: managedId,
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        userId: otherUserId,
      },
      {
        deviceId: managedId,
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        userId,
        visibility: 'private',
        workspaceId,
      },
    ]);
  });

  afterEach(async () => {
    await db.delete(topics).where(inArray(topics.id, topicIds.splice(0)));
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await db.delete(users).where(inArray(users.id, [userId, otherUserId]));
  });

  it('runs the cleanups that waited for the managed device once it connects', async () => {
    const first = await waiting(managedId);
    const second = await waiting(managedId);

    const res = await post(await managedToken());

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ scheduled: true });
    await drained([first, second]);
    expect(mock.cleanup).toHaveBeenCalledTimes(2);
    expect(mock.cleanup).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: managedId, userId, workspaceId: undefined }),
    );
  });

  it('drains a workspace managed device in its workspace, whoever archived the topic', async () => {
    const mine = await waiting(managedId, { workspaceId });
    const teammates = await waiting(managedId, { userId: otherUserId, workspaceId });
    // The same device id as a personal device is another device.
    const personal = await waiting(managedId);

    expect((await post(await managedToken(managedId, workspaceId))).status).toBe(202);

    await drained([mine, teammates]);
    expect(await stateOf(personal)).toBe('pending');
    expect(mock.cleanup).toHaveBeenCalledTimes(2);
    for (const [params] of mock.cleanup.mock.calls)
      expect(params).toMatchObject({ deviceId: managedId, workspaceId });
  });

  it('drains only the device the token names, whatever the request says', async () => {
    const own = await waiting(managedId);
    const otherDevice = await waiting(otherDeviceId);
    const otherUser = await waiting(managedId, { userId: otherUserId });
    const workspace = await waiting(managedId, { workspaceId });

    const res = await post(await managedToken(), { deviceId: otherDeviceId, workspaceId });

    expect(res.status).toBe(202);
    await drained([own]);
    expect(await stateOf(otherDevice)).toBe('pending');
    expect(await stateOf(otherUser)).toBe('pending');
    expect(await stateOf(workspace)).toBe('pending');
    expect(mock.cleanup).toHaveBeenCalledTimes(1);
  });

  it('drains nothing for a device that is gone or was never a managed device', async () => {
    const pending = await waiting('fixture-unknown-device');
    await db
      .insert(devices)
      .values({ deviceId: 'fixture-desktop', identitySource: 'machine-id', userId });
    const desktop = await waiting('fixture-desktop');

    for (const deviceId of ['fixture-unknown-device', 'fixture-desktop'])
      expect((await post(await managedToken(deviceId))).status).toBe(202);

    // Give the scheduled work time to run.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mock.cleanup).not.toHaveBeenCalled();
    expect(await stateOf(pending)).toBe('pending');
    expect(await stateOf(desktop)).toBe('pending');
  });

  it('accepts no token but a managed device token, which still opens no lambda route', async () => {
    const pending = await waiting(managedId);
    const workspaceConnect = await signWorkspaceDeviceToken(workspaceId);

    for (const token of [null, 'not-a-jwt', await signUserJWT(userId), workspaceConnect])
      expect((await post(token)).status).toBe(401);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mock.cleanup).not.toHaveBeenCalled();
    expect(await stateOf(pending)).toBe('pending');
    // Every lambda procedure (`device.drainWorktreeCleanups` included) authenticates
    // through this verifier, which refuses the managed token.
    await expect(validateOIDCJWT(await managedToken())).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });
});
