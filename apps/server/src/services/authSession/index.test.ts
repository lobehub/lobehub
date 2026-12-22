import { users } from '@lobechat/database/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { revokeOIDCArtifactsByUserId } from '@/libs/oidc-provider/access-control';

import { signOutAllDevices } from './index';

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
      getSessionStore: async () => ({ deleteUserSessions }),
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
          deleteUserSessions: vi.fn().mockRejectedValue(new Error('redis down')),
        }),
      }),
    ).rejects.toThrow('redis down');
  });
});
