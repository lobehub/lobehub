// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createRouteRequest } from '@/server/utils/routeRequest';

import { POST } from './route';

const mocks = vi.hoisted(() => ({
  accountRows: [] as { password: string | null; providerId: string }[],
  userRows: [] as { email: string | null; id: string }[],
}));

vi.mock('@/database/server', () => {
  // users lookup ends with `.limit()`, accounts lookup ends with `.where()`
  const select = vi.fn((fields: Record<string, unknown>) => ({
    from: () => ({
      where: () =>
        'providerId' in fields
          ? Promise.resolve(mocks.accountRows)
          : { limit: () => Promise.resolve(mocks.userRows) },
    }),
  }));

  return { serverDB: { select } };
});

const resolve = async (body: unknown) => {
  const response = await POST(
    createRouteRequest('http://localhost/api/auth/resolve-username', {
      body: JSON.stringify(body),
      method: 'POST',
    }),
  );
  return { data: await response.json(), status: response.status };
};

describe('POST /api/auth/resolve-username', () => {
  beforeEach(() => {
    mocks.userRows = [];
    mocks.accountRows = [];
  });

  it("reports how a username signs in without returning the account's email", async () => {
    mocks.userRows = [{ email: 'owner@example.com', id: 'user_1' }];
    mocks.accountRows = [{ password: 'hash', providerId: 'credential' }];

    const { data, status } = await resolve({ username: 'owner' });

    expect(status).toBe(200);
    expect(data).toEqual({ exists: true, hasPassword: true });
    expect(JSON.stringify(data)).not.toContain('owner@example.com');
  });

  it('reports no password for an account that only signs in through a provider', async () => {
    mocks.userRows = [{ email: 'owner@example.com', id: 'user_1' }];
    mocks.accountRows = [{ password: null, providerId: 'github' }];

    const { data } = await resolve({ username: 'owner' });

    expect(data).toEqual({ exists: true, hasPassword: false });
  });

  it('reports an unknown username as not existing', async () => {
    const { data, status } = await resolve({ username: 'nobody' });

    expect(status).toBe(200);
    expect(data).toEqual({ exists: false });
  });

  it('rejects a missing username', async () => {
    const { data, status } = await resolve({ username: '  ' });

    expect(status).toBe(400);
    expect(data.exists).toBe(false);
  });
});
