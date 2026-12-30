// @vitest-environment node
import { generateKeyPairSync, randomUUID } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import { agentOperations, topics, users, workspaces } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { signManagedDeviceToken, signUserJWT } from '@/libs/trpc/utils/internalJwt';

import app from '../../index';

const mock = vi.hoisted(() => ({
  authEnv: { JWKS_KEY: '' },
  interruptTask: vi.fn(),
  service: vi.fn(),
}));
vi.mock('@/envs/auth', () => ({ authEnv: mock.authEnv }));
// The stop itself is `AiAgentService.interruptTask` (the Stop button's); this
// suite covers who may reach it and under whose scope.
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    constructor(...args: unknown[]) {
      mock.service(...args);
    }
    interruptTask = mock.interruptTask;
  },
}));
vi.mock('@/database/core/web-server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getServerDB: async () => db,
}));

let db: LobeChatDatabase;

const deviceId = 'fixture-managed-device';
const owner = randomUUID();
const stranger = randomUUID();
const workspaceId = randomUUID();
const topicId = randomUUID();
const op = {
  /** A local CLI run dispatched to this personal device. */
  mine: randomUUID(),
  /** Same user, another device. */
  otherDevice: randomUUID(),
  /** Same device id, dispatched under another user. */
  otherUser: randomUUID(),
  /** This device id, dispatched under the workspace. */
  workspace: randomUUID(),
  /** A remote-platform run: its device cannot prove the process gone. */
  remote: randomUUID(),
  /** No device route recorded. */
  noRoute: randomUUID(),
};
const route = (value: Record<string, unknown>) => ({ heteroDeviceRoute: value });

const post = (token: string | null, body: unknown) =>
  app.request('/api/device/managed/interrupt-run', {
    body: JSON.stringify(body),
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    method: 'POST',
  });

const personalToken = async (id = deviceId) =>
  (await signManagedDeviceToken({ deviceId: id, expiresIn: 300, sub: owner })).token;
const workspaceToken = async () =>
  (await signManagedDeviceToken({ deviceId, expiresIn: 300, sub: workspaceId, workspaceId })).token;

describe('POST /api/device/managed/interrupt-run', () => {
  beforeAll(async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    mock.authEnv.JWKS_KEY = JSON.stringify({
      keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'fixture' }],
    });
    db = await getTestDB();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mock.interruptTask.mockResolvedValue({
      deviceCancellationConfirmed: true,
      operationId: op.mine,
      success: true,
    });
    await db.insert(users).values([{ id: owner }, { id: stranger }]);
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Fixture', primaryOwnerId: owner, slug: workspaceId });
    await db.insert(topics).values({ id: topicId, userId: owner });
    const personal = { heteroType: 'claude-code' };
    await db.insert(agentOperations).values([
      {
        id: op.mine,
        metadata: route({ ...personal, deviceId, deviceUserId: owner }),
        status: 'running',
        topicId,
        userId: owner,
      },
      {
        id: op.otherDevice,
        metadata: route({ ...personal, deviceId: 'another-device', deviceUserId: owner }),
        status: 'running',
        userId: owner,
      },
      {
        id: op.otherUser,
        metadata: route({ ...personal, deviceId, deviceUserId: stranger }),
        status: 'running',
        userId: stranger,
      },
      {
        id: op.workspace,
        metadata: route({
          ...personal,
          deviceId,
          deviceUserId: owner,
          deviceWorkspaceId: workspaceId,
        }),
        status: 'running',
        userId: owner,
        workspaceId,
      },
      {
        id: op.remote,
        metadata: route({ deviceId, deviceUserId: owner, heteroType: 'hermes' }),
        status: 'running',
        userId: owner,
      },
      { id: op.noRoute, metadata: {}, status: 'running', userId: owner },
    ]);
  });

  afterEach(async () => {
    await db.delete(agentOperations).where(inArray(agentOperations.id, Object.values(op)));
    await db.delete(users).where(inArray(users.id, [owner, stranger]));
  });

  it('stops a run dispatched to the device the token names, under the run owner', async () => {
    const response = await post(await personalToken(), { operationId: op.mine });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ deviceCancellationConfirmed: true, success: true });
    expect(mock.service).toHaveBeenCalledWith(db, owner, { workspaceId: undefined });
    // The topic comes from the run's row, never from the device.
    expect(mock.interruptTask).toHaveBeenCalledExactlyOnceWith({ operationId: op.mine, topicId });
  });

  it('passes on an unconfirmed stop so the device keeps the run for a retry', async () => {
    mock.interruptTask.mockResolvedValue({ deviceCancellationConfirmed: false, success: false });

    const response = await post(await personalToken(), { operationId: op.mine });

    expect(await response.json()).toEqual({ deviceCancellationConfirmed: false, success: false });
  });

  it('stops a workspace device run in the workspace', async () => {
    const response = await post(await workspaceToken(), { operationId: op.workspace });

    expect(response.status).toBe(200);
    expect(mock.service).toHaveBeenCalledWith(db, owner, { workspaceId });
    expect(mock.interruptTask).toHaveBeenCalledExactlyOnceWith({
      operationId: op.workspace,
      topicId: undefined,
    });
  });

  it("never stops a run of another device or another principal's", async () => {
    const personal = await personalToken();
    const workspace = await workspaceToken();
    const refused: Array<[string, string]> = [
      [personal, op.otherDevice],
      [personal, op.otherUser],
      [personal, op.workspace],
      [personal, op.remote],
      [personal, op.noRoute],
      [personal, randomUUID()],
      [workspace, op.mine],
      // The same principal on another device.
      [await personalToken('another-device'), op.mine],
    ];

    for (const [token, operationId] of refused) {
      const response = await post(token, { operationId });
      expect(response.status, operationId).toBe(404);
    }
    expect(mock.service).not.toHaveBeenCalled();
    expect(mock.interruptTask).not.toHaveBeenCalled();
  });

  it('accepts only a managed device token and a well-formed body', async () => {
    expect((await post(null, { operationId: op.mine })).status).toBe(401);
    expect((await post('not-a-jwt', { operationId: op.mine })).status).toBe(401);
    // A user's own token is not a device identity.
    expect((await post(await signUserJWT(owner), { operationId: op.mine })).status).toBe(401);

    const token = await personalToken();
    expect((await post(token, {})).status).toBe(400);
    expect((await post(token, { operationId: op.mine, topicId })).status).toBe(400);
    expect(mock.interruptTask).not.toHaveBeenCalled();
  });
});
