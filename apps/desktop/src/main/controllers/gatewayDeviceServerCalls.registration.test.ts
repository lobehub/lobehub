import { afterEach, describe, expect, it, vi } from 'vitest';

import { OwnDeviceLimitReachedError, postDeviceRegistration } from './gatewayDeviceServerCalls';

vi.mock('@/utils/user-agent', () => ({ setDesktopUserAgentHeader: vi.fn() }));

const INFO = { deviceId: 'd1', hostname: 'mac', identitySource: 'machine-id', platform: 'darwin' };
const AUTH = { serverUrl: 'https://server.example.com', token: 'tok' };

const respond = (status: number, body?: unknown) =>
  vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(body === undefined ? null : JSON.stringify(body), { status }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('postDeviceRegistration', () => {
  it('resolves when the server registers the device', async () => {
    respond(200, { result: { data: { json: {} } } });

    await expect(postDeviceRegistration(INFO, AUTH)).resolves.toBeUndefined();
  });

  it('throws OwnDeviceLimitReachedError when the plan has no device slot left', async () => {
    respond(403, {
      error: {
        json: {
          data: { code: 'FORBIDDEN', errorData: { code: 'OwnDeviceLimitReached', limit: 1 } },
          message: 'You already have 1 of the 1 devices your plan allows.',
        },
      },
    });

    const error = await postDeviceRegistration(INFO, AUTH).catch((e) => e);
    expect(error).toBeInstanceOf(OwnDeviceLimitReachedError);
    expect(error.name).toBe('OwnDeviceLimitReachedError');
    expect(error.message).toBe('You already have 1 of the 1 devices your plan allows.');
  });

  it('stays best-effort for every other failure', async () => {
    respond(403, { error: { json: { data: { code: 'FORBIDDEN' }, message: 'nope' } } });
    await expect(postDeviceRegistration(INFO, AUTH)).resolves.toBeUndefined();

    vi.restoreAllMocks();
    respond(500, 'not json');
    await expect(postDeviceRegistration(INFO, AUTH)).resolves.toBeUndefined();
  });
});
