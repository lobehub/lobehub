import { execFileSync } from 'node:child_process';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  handExecCredentialSpawnEnv,
  MASKED_ENV,
  redeemManagedHandExecEnv,
  redeemManagedRunCredentials,
  redeemOwnCredentialCommand,
  redeemOwnHandExecEnv,
  redeemOwnRunCredentials,
  runCredentialSpawnEnv,
} from './runCredentials';

afterEach(() => {
  vi.unstubAllGlobals();
});

const env = { GITHUB_TOKEN: 'fixture-token' };
const redeem = {
  managed: (serverUrl: string) =>
    redeemManagedRunCredentials({ serverUrl, ticket: 'ticket', token: 'jwt' }),
  own: (serverUrl: string) =>
    redeemOwnRunCredentials({ serverUrl, ticket: 'ticket', token: 'jwt' }),
};
const body = {
  managed: (value: unknown) => ({ env: value }),
  own: (value: unknown) => ({ result: { data: { json: { env: value } } } }),
};

describe.each(['managed', 'own'] as const)('redeeming on a %s computer', (kind) => {
  it('never sends the login token in the clear over the network', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const url of ['http://fixture.invalid', 'https://a:b@fixture.invalid', 'invalid'])
      expect(await redeem[kind](url)).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns the variables, and nothing for a refused or malformed answer', async () => {
    const answer = (response: Response) => {
      vi.stubGlobal('fetch', async () => response);
      return redeem[kind]('https://fixture.invalid');
    };
    expect(await answer(Response.json(body[kind](env)))).toEqual(env);
    expect(await answer(Response.json(body[kind](env), { status: 403 }))).toBeUndefined();
    expect(await answer(Response.json(body[kind]({ PATH: '/tmp' })))).toBeUndefined();
    expect(await answer(Response.json(body[kind](null)))).toBeUndefined();
    expect(await answer(new Response('not json'))).toBeUndefined();
  });
});

describe('redeemOwnRunCredentials', () => {
  it("presents the person's login to the user API, plain http only on this machine", async () => {
    const fetch = vi.fn(async () => Response.json(body.own(env)));
    const redeemed = await redeemOwnRunCredentials({
      fetch,
      serverUrl: 'http://localhost:3010',
      ticket: 'ticket',
      token: 'login',
    });
    expect(redeemed).toEqual(env);
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.href).toBe('http://localhost:3010/trpc/lambda/device.redeemRunCredentials');
    expect(init.headers).toMatchObject({ 'Oidc-Auth': 'login' });
    expect(JSON.parse(init.body as string)).toEqual({ json: { ticket: 'ticket' } });
  });
});

describe('runCredentialSpawnEnv', () => {
  it('never replaces the login the agent runs on', () => {
    const credentials = { ANTHROPIC_API_KEY: 'fixture', OPENAI_API_KEY: 'other' };
    expect(runCredentialSpawnEnv('claude-code', credentials)).toEqual({
      [MASKED_ENV]: 'OPENAI_API_KEY',
      OPENAI_API_KEY: 'other',
    });
    expect(runCredentialSpawnEnv('copilot', { GITHUB_TOKEN: 'fixture' })).toEqual({});
  });

  it('lets git read the GitHub token, over the helpers the device has', () => {
    const inherited = {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'credential.helper',
      GIT_CONFIG_VALUE_0: '!f() { echo username=device; echo password=device; }; f',
    };
    const env = runCredentialSpawnEnv('codex', { GITHUB_TOKEN: 'fixture-token' }, inherited);
    const filled = execFileSync('git', ['credential', 'fill'], {
      env: { ...process.env, ...inherited, ...env, GIT_CONFIG_GLOBAL: '/dev/null' },
      input: 'protocol=https\nhost=github.com\n\n',
    }).toString();
    expect(filled).toContain('username=x-access-token\npassword=fixture-token');
  });
});

describe('Brain-Hand exec env redemption & spawn helpers', () => {
  it('redeems agentEnv and credentials on managed and own Hand devices', async () => {
    const payload = {
      agentEnv: { CUSTOM_ENV: '1' },
      credentials: { GITHUB_TOKEN: 'ghp_hand' },
    };
    const managedFetch = vi.fn(async () => Response.json(payload));
    expect(
      await redeemManagedHandExecEnv({
        fetch: managedFetch,
        serverUrl: 'https://app.lobehub.com',
        ticket: 'ticket-1',
        token: 'managed-jwt',
      }),
    ).toEqual(payload);

    const ownFetch = vi.fn(async () => Response.json({ result: { data: { json: payload } } }));
    expect(
      await redeemOwnHandExecEnv({
        fetch: ownFetch,
        serverUrl: 'http://localhost:3010',
        ticket: 'ticket-2',
        token: 'oidc-jwt',
      }),
    ).toEqual(payload);
  });

  it('keeps provider API keys and wires GitHub git/gh helpers on Hand commands', () => {
    const env = handExecCredentialSpawnEnv({
      ANTHROPIC_API_KEY: 'sk-ant-user',
      GITHUB_TOKEN: 'ghp_hand_token',
    });
    expect(env).toMatchObject({
      ANTHROPIC_API_KEY: 'sk-ant-user',
      GH_TOKEN: 'ghp_hand_token',
      GITHUB_TOKEN: 'ghp_hand_token',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'credential.https://github.com.helper',
      GIT_CONFIG_KEY_1: 'credential.https://github.com.helper',
      [MASKED_ENV]: 'ANTHROPIC_API_KEY,GITHUB_TOKEN',
    });
  });
});

describe('redeemOwnCredentialCommand', () => {
  it('redeems env and file credential commands with OIDC auth and rejects invalid payloads', async () => {
    const filePayload = {
      command: 'cat "$GOOGLE_APPLICATION_CREDENTIALS"',
      env: {},
      files: [
        {
          contentBase64: Buffer.from('{"key":"val"}').toString('base64'),
          envName: 'GOOGLE_APPLICATION_CREDENTIALS',
          fileName: 'sa.json',
          key: 'gcp-sa',
        },
      ],
      operationId: 'op_1',
      sandbox: false,
      sandboxNetwork: false,
    };
    const fetchMock = vi.fn(async () => Response.json({ result: { data: { json: filePayload } } }));
    expect(
      await redeemOwnCredentialCommand({
        fetch: fetchMock,
        serverUrl: 'https://app.lobehub.com',
        ticket: 'ticket-file',
        token: 'oidc-jwt',
      }),
    ).toEqual(filePayload);

    // Refuses non-HTTPS non-loopback origin without fetching.
    fetchMock.mockClear();
    expect(
      await redeemOwnCredentialCommand({
        fetch: fetchMock,
        serverUrl: 'http://evil.example',
        ticket: 'ticket-file',
        token: 'oidc-jwt',
      }),
    ).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();

    // Refuses traversal filename in wire payload.
    const badFetch = vi.fn(async () =>
      Response.json({
        result: {
          data: {
            json: {
              ...filePayload,
              files: [{ ...filePayload.files[0], fileName: '../escape.json' }],
            },
          },
        },
      }),
    );
    expect(
      await redeemOwnCredentialCommand({
        fetch: badFetch,
        serverUrl: 'https://app.lobehub.com',
        ticket: 'ticket-bad',
        token: 'oidc-jwt',
      }),
    ).toBeUndefined();
  });
});
