import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { signIn, signInWithLegacyPasskey } from './auth-client';

// Hoisted because the client keeps the `fetch` it finds when the module loads.
const requests = vi.hoisted(() => {
  const list: Request[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    list.push(new Request(input, init));
    // Ends the sign-in before the browser prompt, which this environment does not have.
    return Response.json({ code: 'STOP' }, { status: 400 });
  });
  return list;
});

beforeEach(() => {
  requests.length = 0;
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
