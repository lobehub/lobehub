import { afterEach, expect, it, vi } from 'vitest';

import { goGatewayLogin } from './goGateway';

afterEach(() => vi.unstubAllGlobals());

it('dials with a new ticket each time, and never with the login', async () => {
  const fetchMock = vi.fn(async () => Response.json({ token: 'ticket' }));
  vi.stubGlobal('fetch', fetchMock);
  const login = goGatewayLogin({
    deviceId: 'laptop',
    getAuth: () => ({ serverUrl: 'https://app.test', token: 'login', tokenType: 'jwt' }),
    workspaceId: 'team',
  });
  expect(login).toMatchObject({ deviceId: 'laptop', requireFreshToken: true, tokenType: 'jwt' });
  await expect(login.getToken!()).resolves.toBe('ticket');
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    'https://app.test/api/agent-runtime/v1/tickets/device',
    expect.objectContaining({ headers: expect.objectContaining({ 'X-Workspace-Id': 'team' }) }),
  );
});
