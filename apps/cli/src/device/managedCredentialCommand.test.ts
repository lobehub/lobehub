import { runCredentialCommand, runOwnCredentialCommand } from '@lobechat/local-file-shell/shell';
import { afterEach, expect, it, vi } from 'vitest';

import { createManagedCommandDeps, createOwnCommandDeps } from './managedCredentialCommand';

vi.mock('@lobechat/local-file-shell/shell', () => ({
  runCredentialCommand: vi.fn(),
  runOwnCredentialCommand: vi.fn(),
}));

const run = () =>
  createManagedCommandDeps('https://fixture.invalid', () => 'fixture-jwt')
    .runManagedCredentialCommand;
const grant = {
  command: 'fixture-command',
  cwd: '/fixture',
  env: { EXAMPLE_TOKEN: 'fixture-private' },
  sandbox: true,
  sandboxNetwork: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([
  'http://127.0.0.1:3010',
  'http://fixture.invalid',
  'file:///tmp',
  'https://user:password@fixture.invalid',
  'invalid',
])('never sends the bearer to %s', async (url) => {
  const fetch = vi.fn();
  const getToken = vi.fn(() => 'fixture-jwt');
  vi.stubGlobal('fetch', fetch);
  expect(
    await createManagedCommandDeps(url, getToken).runManagedCredentialCommand('ticket'),
  ).toMatchObject({ success: false });
  expect(fetch).not.toHaveBeenCalled();
  expect(getToken).not.toHaveBeenCalled();
});

it('executes only the command and policy received on redemption, once at a time', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetch = vi.fn(() => pending.promise);
  vi.stubGlobal('fetch', fetch);
  const rpc = run();
  const first = rpc('ticket');
  expect(await rpc('another-ticket')).toMatchObject({ success: false });
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.mocked(runCredentialCommand).mockResolvedValueOnce({
    exitCode: 0,
    stdout: 'fixture-ok',
    success: true,
  });
  pending.resolve(Response.json(grant));
  expect(await first).toEqual({ exitCode: 0, stdout: 'fixture-ok', success: true });
  expect(runCredentialCommand).toHaveBeenCalledWith(grant);
});

it.each([
  () => new Response('fixture-private', { status: 401 }),
  () => new Response('fixture-private'),
  () => Response.json({ ...grant, sandbox: undefined }),
  () => Response.json({ ...grant, sandboxNetwork: 'true' }),
  () => Response.json({ ...grant, env: { EXAMPLE_TOKEN: 7 } }),
  () => Response.json({ ...grant, env: { ...grant.env, ['__proto__']: 'x' } }),
  () => Response.json({ ...grant, env: { EXAMPLE_TOKEN: 'x'.repeat(140_000) } }),
])('discards failed, malformed and oversized redemptions without executing', async (response) => {
  vi.stubGlobal('fetch', response);
  expect(await run()('ticket')).toEqual({
    error: 'Managed credential command unavailable',
    success: false,
  });
  expect(runCredentialCommand).not.toHaveBeenCalled();
});

it('redeems and executes own-device credential commands only with an OIDC login, never an API key', async () => {
  const fetch = vi.fn(async () => Response.json({ result: { data: { json: grant } } }));
  vi.stubGlobal('fetch', fetch);

  const apiKeyDeps = createOwnCommandDeps(() => ({
    serverUrl: 'https://fixture.invalid',
    token: 'lh_api_key',
    tokenType: 'apiKey',
  }));
  expect(await apiKeyDeps.runManagedCredentialCommand('ticket')).toMatchObject({ success: false });
  expect(fetch).not.toHaveBeenCalled();

  vi.mocked(runOwnCredentialCommand).mockResolvedValueOnce({
    exitCode: 0,
    stdout: 'own-ok',
    success: true,
  });
  const oidcDeps = createOwnCommandDeps(() => ({
    serverUrl: 'https://fixture.invalid',
    token: 'oidc-jwt',
    tokenType: 'oidc',
  }));
  expect(await oidcDeps.runManagedCredentialCommand('ticket')).toEqual({
    exitCode: 0,
    stdout: 'own-ok',
    success: true,
  });
  expect(runOwnCredentialCommand).toHaveBeenCalledWith(grant);
});
