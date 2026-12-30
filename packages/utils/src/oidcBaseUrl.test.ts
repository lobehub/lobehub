import { describe, expect, it, vi } from 'vitest';

import { resolveOidcBaseUrl } from './oidcBaseUrl';

const SERVER = 'https://app.test';

const answering = (serverConfig: unknown, status = 200) =>
  vi.fn(async () => Response.json({ result: { data: { json: { serverConfig } } } }, { status }));

describe('resolveOidcBaseUrl', () => {
  it('uses the address that the server names', async () => {
    const fetch = answering({ oidcPublicUrl: 'https://id.test/' });

    await expect(resolveOidcBaseUrl(`${SERVER}/`, fetch)).resolves.toBe('https://id.test');
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://app.test/trpc/lambda/config.getGlobalConfig',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it.each([
    ['names none', answering({})],
    ['fails', answering({ oidcPublicUrl: 'https://id.test' }, 500)],
    ['answers something else', vi.fn(async () => new Response('<html>'))],
    ['answers null', vi.fn(async () => Response.json(null))],
    [
      'cannot be reached',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    ],
  ])('stays with /oidc of a server that %s', async (_, fetch) => {
    await expect(resolveOidcBaseUrl(SERVER, fetch)).resolves.toBe('https://app.test/oidc');
  });

  it.each([
    'http://id.test',
    'ftp://id.test',
    'https://user:secret@id.test',
    'https://id.test?x=1',
    'id.test',
    '',
    null,
    1,
  ])('does not send tokens to %j', async (oidcPublicUrl) => {
    await expect(resolveOidcBaseUrl(SERVER, answering({ oidcPublicUrl }))).resolves.toBe(
      'https://app.test/oidc',
    );
  });

  it('takes http from a server that is on http itself', async () => {
    const fetch = answering({ oidcPublicUrl: 'http://127.0.0.1:3312' });
    await expect(resolveOidcBaseUrl('http://127.0.0.1:3010', fetch)).resolves.toBe(
      'http://127.0.0.1:3312',
    );
  });
});
