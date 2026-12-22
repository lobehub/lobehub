import { users } from '@lobechat/database/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { revokeOIDCArtifactsByUserId } from '@/libs/oidc-provider/access-control';

import { listUserSessions, revokeUserSession, signOutAllDevices } from './index';

vi.mock('@/libs/oidc-provider/access-control', () => ({
  revokeOIDCArtifactsByUserId: vi.fn(),
}));

vi.mock('@/auth', () => ({ auth: {} }));

describe('signOutAllDevices', () => {
  const calls: string[] = [];
  const where = vi.fn(async () => {
    calls.push('watermark');
  });
  const set = vi.fn(() => ({ where }));
  const update = vi.fn(() => ({ set }));
  const db = { update } as unknown as Parameters<typeof signOutAllDevices>[0];
  const deleteUserSessions = vi.fn(async () => {
    calls.push('sessions');
  });

  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
    vi.mocked(revokeOIDCArtifactsByUserId).mockImplementation(async () => {
      calls.push('oidc');
    });
  });

  it('stamps the watermark, then revokes OIDC artifacts and every web session', async () => {
    const now = new Date('2026-12-22T05:00:00.000Z');

    const result = await signOutAllDevices(db, 'user-1', {
      getSessionStore: async () => ({ deleteSession: vi.fn(), deleteUserSessions }),
      now,
    });

    expect(result).toEqual({ revokedAt: now });
    expect(update).toHaveBeenCalledWith(users);
    expect(set).toHaveBeenCalledWith({ sessionsRevokedAt: now });
    expect(revokeOIDCArtifactsByUserId).toHaveBeenCalledWith(db, 'user-1');
    expect(deleteUserSessions).toHaveBeenCalledWith('user-1');
    expect(calls).toEqual(['watermark', 'oidc', 'sessions']);
  });

  it('does not report success when web sessions could not be deleted', async () => {
    await expect(
      signOutAllDevices(db, 'user-1', {
        getSessionStore: async () => ({
          deleteSession: vi.fn(),
          deleteUserSessions: vi.fn().mockRejectedValue(new Error('redis down')),
        }),
      }),
    ).rejects.toThrow('redis down');
  });
});

/** A select chain that resolves to `rows` at whichever step the query ends. */
const selectReturning = (rows: unknown[]) => {
  const result = Promise.resolve(rows);
  const chain = Object.assign(result, {
    from: vi.fn(() => chain),
    limit: vi.fn(() => result),
    orderBy: vi.fn(() => result),
    where: vi.fn(() => chain),
  });
  return { select: vi.fn(() => chain) } as unknown as Parameters<typeof listUserSessions>[0];
};

describe('listUserSessions', () => {
  it('describes each session from its user agent and marks the current one', async () => {
    const lastActive = new Date('2026-12-22T05:00:00.000Z');
    const db = selectReturning([
      {
        createdAt: lastActive,
        id: 's-mac',
        ipAddress: '1.2.3.4',
        updatedAt: lastActive,
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      {
        createdAt: lastActive,
        id: 's-phone',
        ipAddress: null,
        updatedAt: lastActive,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      },
      {
        createdAt: lastActive,
        id: 's-cli',
        ipAddress: null,
        updatedAt: lastActive,
        userAgent: null,
      },
    ]);

    const sessions = await listUserSessions(db, 'user-1', 's-mac');

    expect(sessions[0]).toMatchObject({
      browser: 'Chrome',
      deviceType: 'desktop',
      id: 's-mac',
      ipAddress: '1.2.3.4',
      isCurrent: true,
      lastActiveAt: lastActive,
    });
    expect(sessions[0].os).toMatch(/^Mac OS/);
    expect(sessions[1]).toMatchObject({ deviceType: 'mobile', isCurrent: false, os: 'iOS 18.1' });
    expect(sessions[2]).toMatchObject({ browser: undefined, deviceType: 'desktop', os: undefined });
    expect(sessions[0]).not.toHaveProperty('token');
  });
});

describe('revokeUserSession', () => {
  it('deletes the session by its token', async () => {
    const deleteSession = vi.fn();
    const db = selectReturning([{ token: 'secret-token' }]);

    await expect(
      revokeUserSession(db, 'user-1', 's-1', {
        getSessionStore: async () => ({ deleteSession, deleteUserSessions: vi.fn() }),
      }),
    ).resolves.toBe(true);
    expect(deleteSession).toHaveBeenCalledWith('secret-token');
  });

  it('does nothing for a session that is not the user’s', async () => {
    const deleteSession = vi.fn();

    await expect(
      revokeUserSession(selectReturning([]), 'user-1', 'someone-elses', {
        getSessionStore: async () => ({ deleteSession, deleteUserSessions: vi.fn() }),
      }),
    ).resolves.toBe(false);
    expect(deleteSession).not.toHaveBeenCalled();
  });
});
