import { describe, expect, it, vi } from 'vitest';

import { deriveFromNativePasskey, isPasskeyDomainOf } from './nativePasskey';
import { PASSKEY_PRF_INPUT } from './passkey';
import { toBase64Url } from './protocol';

const id = new Uint8Array([1, 2, 3]);
const query = { credentialIds: [toBase64Url(id)], rpId: 'lobehub.com', window: new Uint8Array(8) };
const derived = new Uint8Array(32).fill(7);

describe('deriveFromNativePasskey', () => {
  it('should ask for the passkeys of the account with the input the page uses', async () => {
    const deriveFromPasskey = vi.fn(async (_query: any) => new Uint8Array([...derived, ...id]));
    expect(await deriveFromNativePasskey({ deriveFromPasskey }, query)).toEqual({
      credentialId: toBase64Url(id),
      derived,
      state: 'derived',
    });
    const asked = deriveFromPasskey.mock.calls[0][0];
    expect(asked).toMatchObject({ prfInput: PASSKEY_PRF_INPUT, rpId: 'lobehub.com' });
    expect([...asked.credentialIds[0]]).toEqual([...id]);
    expect(JSON.parse(Buffer.from(asked.clientData).toString())).toMatchObject({
      origin: 'https://lobehub.com',
      type: 'webauthn.get',
    });
  });

  it.each([
    ['ENDED', 'ended'],
    ['NO_PRF', 'unsupported'],
    ['NOT_ENTITLED', 'unavailable'],
    ['FAILED', 'unavailable'],
  ])('should report %s as %s', async (code, state) => {
    const deriveFromPasskey = () => Promise.reject(Object.assign(new Error(code), { code }));
    expect(await deriveFromNativePasskey({ deriveFromPasskey }, query)).toMatchObject({ state });
  });

  it('should not ask without passkeys or an addon for it, or take another passkey', async () => {
    const deriveFromPasskey = vi.fn(async () => new Uint8Array([...derived, 9]));
    const none = { ...query, credentialIds: [] };
    expect(await deriveFromNativePasskey({ deriveFromPasskey }, none)).toEqual({
      state: 'unavailable',
    });
    expect(deriveFromPasskey).not.toHaveBeenCalled();
    expect(await deriveFromNativePasskey({}, query)).toEqual({ state: 'unavailable' });
    expect(await deriveFromNativePasskey(null, query)).toEqual({ state: 'unavailable' });
    expect(await deriveFromNativePasskey({ deriveFromPasskey }, query)).toMatchObject({
      state: 'unavailable',
    });
  });
});

describe('isPasskeyDomainOf', () => {
  it.each([
    ['https://app.lobehub.com', 'lobehub.com', true],
    ['https://chat.example.com:8443/', 'chat.example.com', true],
    ['http://localhost:3010', 'localhost', true],
    ['https://chat.example.com', 'bank.com', false],
    ['https://evil-bank.com', 'bank.com', false],
    ['https://example.com', 'com', false],
    ['http://chat.example.com', 'chat.example.com', false],
    ['https://example.com', 'chat.example.com', false],
    ['', 'example.com', false],
  ])('should tell whether %s may ask for passkeys of %s', (server, rpId, expected) => {
    expect(isPasskeyDomainOf(server, rpId)).toBe(expected);
  });
});
