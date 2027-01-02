import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ANTIGRAVITY_RELAY_GEMINI_DIR_ENV } from '@lobechat/heterogeneous-agents/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { credentialRoot, spawnMock } = vi.hoisted(() => ({
  credentialRoot: { dir: '' },
  spawnMock: vi.fn(),
}));

vi.mock('node:child_process', () => ({ spawn: spawnMock }));
vi.mock('./agentCredentials', () => ({ agentCredentialRootDir: () => credentialRoot.dir }));
vi.mock('@lobechat/heterogeneous-agents/quota-sampler', () => ({
  sampleAgentQuota: vi.fn(),
}));
vi.mock('../daemon/taskRegistry', () => ({
  getTask: vi.fn(),
  removeTask: vi.fn(),
  saveTask: vi.fn(),
}));

const { spawnHeteroAgentRun } = await import('./agentRun');
const { closeAllLocalCredentialProxies } = await import('./localCredentialProxy');

const NOW = Date.parse('2026-06-01T00:00:00.000Z');
const EXPIRES = '2026-07-01T00:00:00.000Z';

const baseParams = {
  assistantMessageId: 'asst',
  jwt: 'jwt',
  operationId: 'op',
  prompt: 'hi',
  serverUrl: 'https://app.lobehub.com',
  topicId: 'tpc',
};

const makeFakeChild = () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: { end: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn> };
  };
  child.stdin = { end: vi.fn(), write: vi.fn() };
  return child;
};

const spawnFor = async (params: Parameters<typeof spawnHeteroAgentRun>[0]) => {
  const child = makeFakeChild();
  spawnMock.mockReturnValue(child);
  const ack = spawnHeteroAgentRun(params);
  await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
  child.emit('spawn');
  expect(await ack).toEqual({ status: 'accepted' });
  return {
    args: spawnMock.mock.calls[0][1] as string[],
    env: spawnMock.mock.calls[0][2].env as Record<string, string | undefined>,
  };
};

describe('spawnHeteroAgentRun with a Codex / Antigravity local-proxy credential', () => {
  beforeEach(async () => {
    credentialRoot.dir = await mkdtemp(path.join(os.tmpdir(), 'lh-agent-proxy-run-'));
    vi.stubEnv('HOME', credentialRoot.dir);
    vi.stubEnv('USERPROFILE', credentialRoot.dir);
    vi.stubEnv('CODEX_HOME', undefined);
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    spawnMock.mockReset();
    vi.unstubAllEnvs();
    await closeAllLocalCredentialProxies();
    await rm(credentialRoot.dir, { force: true, recursive: true });
  });

  it('runs Codex against a loopback proxy and never hands it the ChatGPT token', async () => {
    const SECRET = 'chatgpt-access-token-secret';
    vi.stubEnv('OPENAI_API_KEY', 'sk-local');
    const { args, env } = await spawnFor({
      ...baseParams,
      agentType: 'codex',
      runCredential: {
        provider: 'codex',
        secret: {
          accountId: 'acct_1',
          expiresAt: EXPIRES,
          token: SECRET,
          type: 'codex-chatgpt-local-proxy',
        },
      },
    });

    const serialized = JSON.stringify({ args, env });
    expect(serialized).not.toContain(SECRET);
    expect(env).not.toHaveProperty('OPENAI_API_KEY');
    const codexHome = env.CODEX_HOME!;
    expect(codexHome.startsWith(path.join(credentialRoot.dir, 'codex-relay'))).toBe(true);
    const config = await readFile(path.join(codexHome, 'config.toml'), 'utf8');
    expect(config).toMatch(/base_url = "http:\/\/127\.0\.0\.1:\d+"/);
    expect(config).not.toContain(SECRET);
  });

  it('runs Antigravity on a placeholder login with CLOUD_CODE_URL at the proxy', async () => {
    const SECRET = 'ya29.google-access-token-secret';
    vi.stubEnv('GEMINI_API_KEY', 'local-key');
    vi.stubEnv('GOOGLE_API_KEY', 'local-google-key');
    const { args, env } = await spawnFor({
      ...baseParams,
      agentType: 'antigravity',
      runCredential: {
        provider: 'antigravity',
        secret: {
          email: 'plan@example.com',
          expiresAt: EXPIRES,
          token: SECRET,
          type: 'antigravity-oauth-local-proxy',
        },
      },
    });

    expect(JSON.stringify({ args, env })).not.toContain(SECRET);
    expect(env.CLOUD_CODE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1');
    expect(env).not.toHaveProperty('GEMINI_API_KEY');
    expect(env).not.toHaveProperty('GOOGLE_API_KEY');
    const geminiDir = env[ANTIGRAVITY_RELAY_GEMINI_DIR_ENV]!;
    expect(
      geminiDir.startsWith(path.join(credentialRoot.dir, 'antigravity', 'loopback-gemini')),
    ).toBe(true);
    const login = JSON.parse(
      await readFile(path.join(geminiDir, 'antigravity-cli', 'antigravity-oauth-token'), 'utf8'),
    );
    expect(login).toMatchObject({
      auth_method: 'consumer',
      id_token_email: 'plan@example.com',
      token: { expiry: EXPIRES, token_type: 'Bearer' },
    });
    expect(login.token.access_token).not.toBe(SECRET);
    expect(login.token.refresh_token).toBe('lobehub-local-proxy-no-refresh');
    const settings = JSON.parse(
      await readFile(path.join(geminiDir, 'antigravity-cli', 'settings.json'), 'utf8'),
    );
    expect(settings).not.toHaveProperty('modelProvider');
  });

  it('extends placeholder Antigravity token expiry to 24h when managed mid-run renewal is wired', async () => {
    const SECRET = 'ya29.one-hour-google-token';
    const oneHourExpiry = new Date(NOW + 60 * 60 * 1000).toISOString();
    const { args, env } = await spawnFor({
      ...baseParams,
      agentType: 'antigravity',
      getManagedAuthToken: () => 'managed-device-jwt',
      runCredential: {
        provider: 'antigravity',
        secret: {
          email: 'plan@example.com',
          expiresAt: oneHourExpiry,
          token: SECRET,
          type: 'antigravity-oauth-local-proxy',
        },
      },
    });

    expect(JSON.stringify({ args, env })).not.toContain(SECRET);
    expect(JSON.stringify({ args, env })).not.toContain('managed-device-jwt');
    const geminiDir = env[ANTIGRAVITY_RELAY_GEMINI_DIR_ENV]!;
    const login = JSON.parse(
      await readFile(path.join(geminiDir, 'antigravity-cli', 'antigravity-oauth-token'), 'utf8'),
    );
    const expiryMs = Date.parse(login.token.expiry);
    expect(expiryMs).toBeGreaterThanOrEqual(NOW + 24 * 60 * 60 * 1000);
    expect(expiryMs).toBeLessThan(NOW + 24 * 60 * 60 * 1000 + 60_000);
    expect(login.token.access_token).not.toBe(SECRET);
  });

  it('rejects an expired proxied credential without spawning', async () => {
    const error = vi.fn();
    const ack = await spawnHeteroAgentRun(
      {
        ...baseParams,
        agentType: 'antigravity',
        runCredential: {
          provider: 'antigravity',
          secret: {
            expiresAt: '2026-05-01T00:00:00.000Z',
            token: 'ya29.expired',
            type: 'antigravity-oauth-local-proxy',
          },
        },
      },
      { error, info: vi.fn() },
    );
    expect(ack).toMatchObject({ reason: expect.stringMatching(/expired/), status: 'rejected' });
    expect(spawnMock).not.toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain('ya29.expired');
  });
});
