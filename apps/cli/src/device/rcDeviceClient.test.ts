import { describe, expect, it, vi } from 'vitest';

import { RcDeviceClient } from './rcDeviceClient';

describe('RcDeviceClient', () => {
  it('fetches device info with bearer auth', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          driver: 'Emulatorx86Sim',
          foldable: true,
          model: 'iphone-duo',
          name: 'duo1',
          platform: 'AppleiOS',
          state: 'running',
        }),
        { status: 200 },
      ),
    );

    const client = new RcDeviceClient({
      baseUrl: 'http://127.0.0.1:44773/',
      fetchImpl: fetchMock as unknown as typeof fetch,
      token: 'tok-abc',
    });

    const info = await client.fetchInfo();
    expect(info.name).toBe('duo1');
    expect(info.foldable).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:44773/info',
      expect.objectContaining({
        headers: { Authorization: 'Bearer tok-abc' },
        method: 'GET',
      }),
    );
  });

  it('installs app from URL and sends hardware button press', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ bundleID: 'com.lobehub.lobot', launched: true }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const client = new RcDeviceClient({
      baseUrl: 'http://127.0.0.1:44773',
      fetchImpl: fetchMock as unknown as typeof fetch,
      token: 'tok-abc',
    });

    const installed = await client.installApp('https://example.com/Lobot.ipa', {
      bundleId: 'com.lobehub.lobot',
      launch: true,
    });
    expect(installed.launched).toBe(true);

    await client.pressButton('side', 1200);
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:44773/input/button',
      expect.objectContaining({
        body: JSON.stringify({ button: 'side', durationMs: 1200 }),
        method: 'POST',
      }),
    );
  });
});
