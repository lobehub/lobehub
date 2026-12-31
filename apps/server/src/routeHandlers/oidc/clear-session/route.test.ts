// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RouteRequest } from '@/server/utils/routeRequest';

import { POST } from './route';

const mocks = vi.hoisted(() => ({ clearCurrentOIDCSession: vi.fn(), getUserAuth: vi.fn() }));

vi.mock('@lobechat/database', () => ({ serverDB: {} }));
vi.mock('@lobechat/utils/server', () => ({ getUserAuth: mocks.getUserAuth }));
vi.mock('@/libs/oidc-provider/session-cleanup', () => ({
  clearCurrentOIDCSession: mocks.clearCurrentOIDCSession,
}));

const request = Object.assign(new Request('https://app.test/oidc/clear-session'), {
  cookies: { get: () => undefined },
}) as unknown as RouteRequest;

describe('POST /oidc/clear-session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserAuth.mockResolvedValue({ userId: 'user-1' });
  });

  it('takes the session away from the browser when the OIDC service cannot end it', async () => {
    mocks.clearCurrentOIDCSession.mockImplementation(async (_db, context) => {
      context.setCookie('_session', '', { expires: new Date(0), httpOnly: true, path: '/' });
      throw new Error('unavailable');
    });

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ cleared: false });
    expect(response.headers.get('set-cookie')).toContain('_session=;');
  });
});
