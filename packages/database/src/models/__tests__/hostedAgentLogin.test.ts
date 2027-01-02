// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { getTestDB } from '../../core/getTestDB';
import {
  agentProviderAccountLogins,
  agentProviderAccounts,
  devices,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentProviderAccountModel } from '../agentQuota';
import { HostedAgentLoginModel } from '../hostedAgentLogin';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'hosted-login-user';
const otherUserId = 'hosted-login-other';
const workspaceId = 'hosted-login-ws';

const credentials = (name: string) => ({
  accessToken: `access-${name}`,
  accountId: `chatgpt-${name}`,
  expiresAt: Date.UTC(2027, 0, 1),
  refreshToken: `refresh-${name}`,
});
const identity = (name: string) => ({
  email: `${name}@example.com`,
  externalAccountId: `ext-${name}`,
  planTier: 'pro',
});

let model: HostedAgentLoginModel;
let originalSecret: string | undefined;

beforeEach(async () => {
  originalSecret = process.env.KEY_VAULTS_SECRET;
  process.env.KEY_VAULTS_SECRET = 'ofQiJCXLF8mYemwfMWLOHoHimlPu91YmLfU7YZ4lreQ=';
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  model = new HostedAgentLoginModel(serverDB, userId, 'codex');
});

afterEach(async () => {
  process.env.KEY_VAULTS_SECRET = originalSecret;
  await serverDB.delete(users);
});

const rows = () => serverDB.select().from(agentProviderAccounts);

const recordDeviceLogin = async (accountId: string) => {
  const [device] = await serverDB
    .insert(devices)
    .values({ deviceId: 'dev-1', identitySource: 'machine-id', userId })
    .returning();
  await serverDB
    .insert(agentProviderAccountLogins)
    .values({ accountId, deviceId: device.id, userId });
};

describe('HostedAgentLoginModel', () => {
  it('stores the tokens encrypted and never returns them with the account', async () => {
    const { account } = await model.save(identity('a'), credentials('a'));

    const [row] = await rows();
    expect(row.credentials).toBeTruthy();
    expect(row.credentials).not.toContain('access-a');
    expect(row.credentials).not.toContain('refresh-a');
    expect(row).toMatchObject({ credentialMode: 'managed', userId, workspaceId: null });
    expect(account).not.toHaveProperty('credentials');
    expect(await model.find()).not.toHaveProperty('credentials');
    expect((await model.find())?.email).toBe('a@example.com');
  });

  it('is only visible to the person who signed in', async () => {
    await model.save(identity('a'), credentials('a'));

    const other = new HostedAgentLoginModel(serverDB, otherUserId, 'codex');
    expect(await other.find()).toBeUndefined();
    expect(await other.withCredentials(async () => undefined)).toBeUndefined();
    expect(await other.remove()).toEqual([]);
    expect(await model.find()).toBeDefined();
  });

  it('does not show up in a workspace the person is in', async () => {
    await serverDB
      .insert(workspaces)
      .values({ id: workspaceId, name: 'ws', primaryOwnerId: userId, slug: 'hosted-login-ws' });
    await model.save(identity('a'), credentials('a'));

    expect(await new AgentProviderAccountModel(serverDB, userId, workspaceId).list()).toEqual([]);
  });

  it('replaces the login of another account and hands back its tokens', async () => {
    await model.save(identity('a'), credentials('a'));
    const { replaced } = await model.save(identity('b'), credentials('b'));

    expect(replaced.map((r) => r.refreshToken)).toEqual(['refresh-a']);
    expect((await rows()).map((r) => r.externalAccountId)).toEqual(['ext-b']);
  });

  it('keeps one login when two accounts sign in at the same time', async () => {
    const saved = await Promise.all([
      model.save(identity('a'), credentials('a')),
      model.save(identity('b'), credentials('b')),
    ]);

    expect(await rows()).toHaveLength(1);
    expect(saved.flatMap((s) => s.replaced)).toHaveLength(1);
  });

  it('keeps the row and routing mode of an account a device already reported', async () => {
    const reported = await new AgentProviderAccountModel(serverDB, userId).upsertByIdentity(
      'codex',
      identity('a'),
    );
    await recordDeviceLogin(reported!.id);

    const { account } = await model.save(identity('a'), credentials('a'));
    expect(account).toMatchObject({ credentialMode: 'referenced', id: reported!.id });

    expect((await model.remove()).map((r) => r.refreshToken)).toEqual(['refresh-a']);
    expect(await rows()).toMatchObject([
      { credentialMode: 'referenced', credentials: null, id: reported!.id, tokenExpiresAt: null },
    ]);
  });

  it('removes an account only this login put there', async () => {
    await model.save(identity('a'), credentials('a'));
    await model.remove();
    expect(await rows()).toEqual([]);
  });

  it('stores rotated tokens and marks a dead login', async () => {
    await model.save(identity('a'), credentials('a'));

    const rotated = await model.withCredentials(async ({ credentials: current }) => {
      expect(current.refreshToken).toBe('refresh-a');
      return { credentials: { ...current, accessToken: 'access-2', refreshToken: 'refresh-2' } };
    });
    expect(rotated?.credentials.accessToken).toBe('access-2');

    const dead = await model.withCredentials(async ({ credentials: current }) => {
      expect(current.refreshToken).toBe('refresh-2');
      return { expired: true };
    });
    expect(dead?.account.status).toBe('expired');
    expect((await model.find())?.status).toBe('expired');

    // Signing in again brings it back.
    await model.save(identity('a'), credentials('a'));
    expect((await model.find())?.status).toBe('active');
  });

  it('keeps the stored tokens when the refresh throws', async () => {
    await model.save(identity('a'), credentials('a'));
    await expect(
      model.withCredentials(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const login = await model.withCredentials(async () => undefined);
    expect(login?.credentials.refreshToken).toBe('refresh-a');
  });

  it('treats tokens encrypted under another key as no login', async () => {
    const { account } = await model.save(identity('a'), credentials('a'));
    await serverDB
      .update(agentProviderAccounts)
      .set({ credentials: '00:00:00' })
      .where(eq(agentProviderAccounts.id, account.id));
    expect(await model.withCredentials(async () => undefined)).toBeUndefined();
  });

  it('treats credentials that do not hold JSON as no login', async () => {
    const { account } = await model.save(identity('a'), credentials('a'));
    const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
    const notJson = await gateKeeper.encrypt('not json');
    await serverDB
      .update(agentProviderAccounts)
      .set({ credentials: notJson })
      .where(eq(agentProviderAccounts.id, account.id));

    expect(await model.withCredentials(async () => undefined)).toBeUndefined();
    // The account itself is still listed.
    expect((await model.find())?.id).toBe(account.id);
  });
});
