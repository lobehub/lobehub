import superjson from 'superjson';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getProviderBindingRuntime, settleServerDefaultOperation } from './providerBindingPort';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getProviderBindingRuntime', () => {
  it('fetches only the selected provider under the current Desktop identity', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () =>
        ({
          result: {
            data: superjson.serialize({
              enabled: true,
              runtimeConfig: {
                config: {},
                keyVaults: { apiKey: 'secret' },
                settings: { sdkType: 'anthropic' },
              },
            }),
          },
        }) as any,
      ok: true,
      status: 200,
      statusText: 'OK',
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getProviderBindingRuntime(
      {
        getAccessToken: async () => 'token-1',
        getServerUrl: async () => 'https://app.example.com/',
      },
      {
        apiConfig: { model: 'claude-test', providerId: 'anthropic-custom' },
        kind: 'provider',
      },
    );

    expect(result.runtimeConfig?.keyVaults.apiKey).toBe('secret');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://app.example.com/trpc/lambda/aiProvider.getProviderBindingRuntime',
      expect.objectContaining({
        headers: expect.objectContaining({
          'Oidc-Auth': 'token-1',
        }),
        method: 'POST',
      }),
    );
    const request = fetchMock.mock.calls[0][1];
    expect(request.headers).not.toHaveProperty('X-Workspace-Id');
    expect(superjson.deserialize(JSON.parse(request.body))).toEqual({ id: 'anthropic-custom' });
  });
});

describe('settleServerDefaultOperation', () => {
  const auth = {
    getAccessToken: async () => 'token-1',
    getServerUrl: async () => 'https://app.example.com/',
  };
  const settle = async (input: Parameters<typeof settleServerDefaultOperation>[1]) => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({ result: { data: superjson.serialize({ success: true }) } }),
      ok: true,
      status: 200,
      statusText: 'OK',
    });
    vi.stubGlobal('fetch', fetchMock);
    await settleServerDefaultOperation(auth, input);
    return superjson.deserialize(JSON.parse(fetchMock.mock.calls[0][1].body));
  };

  it('sends why the run failed, within the length the server accepts', async () => {
    expect(
      await settle({
        error: { message: 'x'.repeat(5000) },
        operationId: 'op-1',
        result: 'error',
      }),
    ).toEqual({ error: { message: 'x'.repeat(4000) }, operationId: 'op-1', result: 'error' });
  });

  it('sends no error for a run that finished or was cancelled', async () => {
    expect(await settle({ operationId: 'op-1', result: 'done' })).toEqual({
      operationId: 'op-1',
      result: 'done',
    });
    expect(
      await settle({ cancelled: true, error: { message: 'stopped' }, operationId: 'op-1' }),
    ).toEqual({ operationId: 'op-1' });
  });
});
