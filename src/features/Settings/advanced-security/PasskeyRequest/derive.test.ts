import { afterEach, describe, expect, it, vi } from 'vitest';

import { deriveFromPasskey } from './derive';

const OPTIONS = {
  allowCredentials: [{ id: 'AQ', transports: ['internal' as const] }, { id: 'Ag' }],
  rpId: 'example.com',
};

const browser = (get: (request: any) => unknown) => {
  const spy = vi.fn(async (request: any) => get(request));
  vi.stubGlobal('navigator', { credentials: { get: spy } });
  return spy;
};
const credential = (prf?: unknown) => ({
  getClientExtensionResults: () => ({ prf }),
  rawId: new Uint8Array([1]).buffer,
});

describe('deriveFromPasskey', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('should return what the passkey derived', async () => {
    const first = new Uint8Array(32).fill(7);
    const get = browser(() => credential({ results: { first: first.buffer } }));
    expect(await deriveFromPasskey(OPTIONS, ['AQ'])).toEqual({
      credentialId: 'AQ',
      derived: first,
      state: 'derived',
    });
    const { publicKey } = get.mock.calls[0][0];
    expect(publicKey).toMatchObject({ rpId: 'example.com', userVerification: 'required' });
    expect(publicKey.allowCredentials).toHaveLength(1);
  });

  it.each([undefined, {}, { enabled: true }])(
    'should tell a passkey that cannot derive a secret: %j',
    async (prf) => {
      browser(() => credential(prf));
      expect(await deriveFromPasskey(OPTIONS, ['AQ'])).toEqual({ state: 'unsupported' });
    },
  );

  it('should tell a prompt that was dismissed from a real error', async () => {
    browser(() => {
      throw new DOMException('no', 'NotAllowedError');
    });
    expect(await deriveFromPasskey(OPTIONS, ['AQ'])).toEqual({ state: 'ended' });
    browser(() => {
      throw new DOMException('no', 'SecurityError');
    });
    await expect(deriveFromPasskey(OPTIONS, ['AQ'])).rejects.toThrow();
  });
});
