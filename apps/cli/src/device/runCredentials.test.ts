import { execFileSync } from 'node:child_process';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MASKED_ENV } from '../utils/secretMasker';
import { redeemRunCredentials, runCredentialSpawnEnv } from './runCredentials';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('redeemRunCredentials', () => {
  it('never sends the device token over anything but https', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const url of ['http://fixture.invalid', 'https://a:b@fixture.invalid', 'invalid'])
      expect(await redeemRunCredentials('ticket', url, 'jwt')).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns the variables, and nothing for a refused or malformed answer', async () => {
    const answer = (response: Response) => {
      vi.stubGlobal('fetch', async () => response);
      return redeemRunCredentials('ticket', 'https://fixture.invalid', 'jwt');
    };
    const env = { GITHUB_TOKEN: 'fixture-token' };
    expect(await answer(Response.json({ env }))).toEqual(env);
    expect(await answer(Response.json({ env }, { status: 403 }))).toBeUndefined();
    expect(await answer(Response.json({ env: { PATH: '/tmp' } }))).toBeUndefined();
    expect(await answer(new Response('not json'))).toBeUndefined();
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
