import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { signIn, signInWithLegacyPasskey } from './auth-client';

// Hoisted because the client keeps the `fetch` it finds when the module loads.
const requests = vi.hoisted(() => {
  const list: Request[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    list.push(new Request(input, init));
    const { url } = list.at(-1)!;
    return Response.json(
      url.includes('/generate-') ? { challenge: 'AAAA' } : { session: {}, user: {} },
    );
  });
  return list;
});

const bytes = new Uint8Array([1, 2, 3]).buffer;

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('PublicKeyCredential', class {});
  // Stands in for the browser prompt, which this environment does not have.
  Object.defineProperty(navigator, 'credentials', {
    configurable: true,
    value: {
      get: async () => ({
        authenticatorAttachment: 'cross-platform',
        getClientExtensionResults: () => ({}),
        id: 'cred-old',
        rawId: bytes,
        response: { authenticatorData: bytes, clientDataJSON: bytes, signature: bytes },
        type: 'public-key',
      }),
    },
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const passkeyRequest = () => {
  const request = requests.find(({ url }) => url.includes('/passkey/'));
  return { rp: request?.headers.get('x-passkey-rp'), url: request?.url };
};

it('asks for a passkey of the current domain by default', async () => {
  await signIn.passkey();

  expect(passkeyRequest()).toEqual({
    rp: 'current',
    url: expect.stringContaining('/passkey/generate-authenticate-options'),
  });
});

it('asks for a passkey of the former domain when signing in with a legacy one', async () => {
  await signInWithLegacyPasskey();

  expect(passkeyRequest()).toEqual({
    rp: 'legacy',
    url: expect.stringContaining('/passkey/generate-authenticate-options'),
  });
});

it('tells which legacy passkey was used and whether it is on this device', async () => {
  await expect(signInWithLegacyPasskey()).resolves.toMatchObject({
    error: null,
    webauthn: { response: { authenticatorAttachment: 'cross-platform', id: 'cred-old' } },
  });
});
