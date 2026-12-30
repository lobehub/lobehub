import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ANTIGRAVITY_RELAY_GEMINI_DIR_ENV } from '@lobechat/heterogeneous-agents/protocol';
import type { AgentRunCredential } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ANTIGRAVITY_CREDENTIAL_OVERRIDDEN_ENV,
  resolveAgentCredentialSpawnEnv,
  resolveRunCredentialSpawnEnv,
} from './spawnEnv';
import { installAgentCredential } from './store';

const INSTALLED_TOKEN = 'sk-ant-oat01-installed-token-value';
const RUN_TOKEN = 'sk-ant-oat01-run-token-value';
const NOW = Date.parse('2026-06-01T00:00:00.000Z');

const OVERRIDDEN_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_VERTEX',
];

let tempDir: string;
let rootDir: string;
const options = () => ({ homeDir: tempDir, inheritedEnv: {}, now: () => NOW, rootDir });
const configDir = () => path.join(rootDir, 'claude-code', 'config');

const runCredential = (expiresAt = '2026-07-01T00:00:00.000Z'): AgentRunCredential => ({
  provider: 'claude-code',
  secret: { expiresAt, token: RUN_TOKEN, type: 'claude-oauth-token' },
});

/** Every file under `dir`, recursively, with its contents. */
const readTree = async (dir: string): Promise<string> => {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  const contents = await Promise.all(
    files.map((entry) => readFile(path.join(entry.parentPath, entry.name), 'utf8')),
  );
  return contents.join('\n');
};

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'lh-run-cred-'));
  rootDir = path.join(tempDir, 'agent-credentials');
});

afterEach(async () => {
  await rm(tempDir, { force: true, recursive: true });
});

describe('resolveRunCredentialSpawnEnv', () => {
  it('spawns Claude Code on the run token in the managed config dir', async () => {
    const result = await resolveRunCredentialSpawnEnv('claude-code', runCredential(), options());

    expect(result).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: RUN_TOKEN,
        CLAUDE_CONFIG_DIR: configDir(),
      },
      kind: 'spawn',
      unsetEnv: OVERRIDDEN_ENV,
    });
    expect((await stat(configDir())).isDirectory()).toBe(true);
  });

  it('never writes the run token to disk', async () => {
    // Seed a user settings file so the profile seeding actually writes files.
    await mkdir(path.join(tempDir, '.claude'), { recursive: true });
    await writeFile(path.join(tempDir, '.claude', 'settings.json'), '{"theme":"dark"}');

    await resolveRunCredentialSpawnEnv('claude-code', runCredential(), options());

    expect(await readTree(rootDir)).not.toContain(RUN_TOKEN);
    // No installed credential appears: a later run without one stays on the device login.
    expect((await resolveAgentCredentialSpawnEnv('claude-code', options())).kind).toBe('none');
  });

  it.skipIf(process.platform === 'win32')('keeps the profile dirs owner-only', async () => {
    await resolveRunCredentialSpawnEnv('claude-code', runCredential(), options());

    expect((await stat(rootDir)).mode & 0o777).toBe(0o700);
    expect((await stat(configDir())).mode & 0o777).toBe(0o700);
  });

  it('takes precedence over an installed credential', async () => {
    await installAgentCredential(
      {
        provider: 'claude-code',
        secret: {
          expiresAt: '2026-07-01T00:00:00.000Z',
          token: INSTALLED_TOKEN,
          type: 'claude-oauth-token',
        },
      },
      { rootDir },
    );

    const result = await resolveRunCredentialSpawnEnv('claude-code', runCredential(), options());

    expect(result.kind === 'spawn' && result.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(RUN_TOKEN);
  });

  it('rejects an expired run credential without naming the token', async () => {
    const result = await resolveRunCredentialSpawnEnv(
      'claude-code',
      runCredential('2026-05-31T23:59:59.000Z'),
      options(),
    );

    expect(result.kind).toBe('reject');
    expect(result.kind === 'reject' && result.reason).toContain('expired at 2026-05-31T23:59:59');
    expect(JSON.stringify(result)).not.toContain(RUN_TOKEN);
  });

  it.each([
    ['an unparsable expiry', { ...runCredential().secret, expiresAt: 'soon' }],
    ['an empty token', { ...runCredential().secret, token: '  ' }],
    ['another secret type', { authJson: '{}', type: 'codex-auth-json' }],
  ])('rejects a run credential with %s', async (_label, secret) => {
    const result = await resolveRunCredentialSpawnEnv(
      'claude-code',
      { provider: 'claude-code', secret } as unknown as AgentRunCredential,
      options(),
    );

    expect(result.kind).toBe('reject');
    expect(JSON.stringify(result)).not.toContain(RUN_TOKEN);
  });

  it('ignores a missing credential and other agent types', async () => {
    expect(await resolveRunCredentialSpawnEnv('claude-code', undefined, options())).toEqual({
      kind: 'none',
    });
    expect(await resolveRunCredentialSpawnEnv('codex', runCredential(), options())).toEqual({
      kind: 'none',
    });
  });
});

const RELAY_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.relay-run-token';
const RELAY_BASE_URL = 'https://relay.example.com/anthropic';

const relayCredential = (
  overrides: Partial<Record<'baseUrl' | 'expiresAt' | 'token', string>> = {},
): AgentRunCredential => ({
  provider: 'claude-code',
  secret: {
    baseUrl: RELAY_BASE_URL,
    expiresAt: '2026-06-01T04:00:00.000Z',
    token: RELAY_TOKEN,
    type: 'anthropic-relay',
    ...overrides,
  },
});

describe('resolveRunCredentialSpawnEnv (anthropic-relay)', () => {
  it('points Claude Code at the relay with the run token and no account credential', async () => {
    const result = await resolveRunCredentialSpawnEnv('claude-code', relayCredential(), options());

    expect(result).toEqual({
      env: {
        ANTHROPIC_AUTH_TOKEN: RELAY_TOKEN,
        ANTHROPIC_BASE_URL: RELAY_BASE_URL,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CONFIG_DIR: configDir(),
      },
      kind: 'spawn',
      unsetEnv: [
        'ANTHROPIC_API_KEY',
        'CLAUDE_CODE_USE_BEDROCK',
        'CLAUDE_CODE_USE_FOUNDRY',
        'CLAUDE_CODE_USE_MANTLE',
        'CLAUDE_CODE_USE_VERTEX',
        'CLAUDE_CODE_OAUTH_TOKEN',
      ],
    });
  });

  it('takes precedence over an installed OAuth token and never exposes it', async () => {
    await installAgentCredential(
      {
        provider: 'claude-code',
        secret: {
          expiresAt: '2026-07-01T00:00:00.000Z',
          token: INSTALLED_TOKEN,
          type: 'claude-oauth-token',
        },
      },
      { rootDir },
    );

    const result = await resolveRunCredentialSpawnEnv('claude-code', relayCredential(), options());

    expect(result.kind).toBe('spawn');
    expect(JSON.stringify(result)).not.toContain(INSTALLED_TOKEN);
    expect(result.kind === 'spawn' && result.unsetEnv).toContain('CLAUDE_CODE_OAUTH_TOKEN');
  });

  it('allows plain HTTP only to this machine', async () => {
    const local = await resolveRunCredentialSpawnEnv(
      'claude-code',
      relayCredential({ baseUrl: 'http://localhost:3010/relay' }),
      options(),
    );
    expect(local.kind === 'spawn' && local.env.ANTHROPIC_BASE_URL).toBe(
      'http://localhost:3010/relay',
    );
  });

  it.each([
    ['plain HTTP to another host', { baseUrl: 'http://relay.example.com' }],
    ['credentials in the URL', { baseUrl: 'https://user:pass@relay.example.com' }],
    ['a query string', { baseUrl: 'https://relay.example.com/?token=x' }],
    ['a non-URL base', { baseUrl: 'relay.example.com' }],
    ['an empty token', { token: ' ' }],
  ])('rejects a relay credential with %s', async (_label, overrides) => {
    const result = await resolveRunCredentialSpawnEnv(
      'claude-code',
      relayCredential(overrides),
      options(),
    );

    expect(result).toEqual({
      kind: 'reject',
      reason: 'The Claude Code credential LobeHub sent for this run is malformed.',
    });
  });

  it('rejects an expired run token without naming it', async () => {
    const result = await resolveRunCredentialSpawnEnv(
      'claude-code',
      relayCredential({ expiresAt: '2026-05-31T23:00:00.000Z' }),
      options(),
    );

    expect(result.kind).toBe('reject');
    expect(JSON.stringify(result)).not.toContain(RELAY_TOKEN);
  });

  it('fails closed if claude-oauth-local-proxy reaches spawnEnv directly without a loopback proxy', async () => {
    const result = await resolveRunCredentialSpawnEnv(
      'claude-code',
      {
        provider: 'claude-code',
        secret: {
          expiresAt: '2026-06-01T04:00:00.000Z',
          token: 'sk-ant-oat-never-direct',
          type: 'claude-oauth-local-proxy',
        },
      },
      options(),
    );

    expect(result).toEqual({
      kind: 'reject',
      reason: 'The Claude Code credential LobeHub sent for this run is malformed.',
    });
    expect(JSON.stringify(result)).not.toContain('sk-ant-oat-never-direct');
  });
});

describe('resolveAgentCredentialSpawnEnv (installed Claude Code credential)', () => {
  it('also scrubs the token from Claude Code subprocesses', async () => {
    await installAgentCredential(
      {
        provider: 'claude-code',
        secret: {
          expiresAt: '2026-07-01T00:00:00.000Z',
          token: INSTALLED_TOKEN,
          type: 'claude-oauth-token',
        },
      },
      { rootDir },
    );

    expect(await resolveAgentCredentialSpawnEnv('claude-code', options())).toEqual({
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: INSTALLED_TOKEN,
        CLAUDE_CONFIG_DIR: configDir(),
      },
      kind: 'spawn',
      unsetEnv: OVERRIDDEN_ENV,
    });
  });
});

const CODEX_RELAY_TOKEN = 'lbk_codex-relay-run-token';
const CODEX_RELAY_BASE_URL = 'https://relay.example.com/v1';

const codexRelayCredential = (
  overrides: Partial<Record<'baseUrl' | 'expiresAt' | 'token' | 'type', string>> = {},
): AgentRunCredential =>
  ({
    provider: 'codex',
    secret: {
      baseUrl: CODEX_RELAY_BASE_URL,
      expiresAt: '2026-06-01T04:00:00.000Z',
      token: CODEX_RELAY_TOKEN,
      type: 'openai-relay',
      ...overrides,
    },
  }) as AgentRunCredential;

describe('resolveRunCredentialSpawnEnv (openai-relay for Codex)', () => {
  const relayHome = (baseUrl = CODEX_RELAY_BASE_URL) =>
    path.join(
      rootDir,
      'codex-relay',
      createHash('sha256').update(baseUrl).digest('hex').slice(0, 16),
      'home',
    );

  it('points Codex at the relay through its own CODEX_HOME, the token only in env', async () => {
    const result = await resolveRunCredentialSpawnEnv('codex', codexRelayCredential(), options());

    expect(result).toEqual({
      env: { CODEX_HOME: relayHome(), LOBEHUB_CODEX_RELAY_TOKEN: CODEX_RELAY_TOKEN },
      kind: 'spawn',
      unsetEnv: ['CODEX_API_KEY', 'OPENAI_API_KEY'],
    });
    const config = await readFile(path.join(relayHome(), 'config.toml'), 'utf8');
    expect(config.startsWith('model_provider = "lobehub_relay"\n')).toBe(true);
    expect(config).toContain('[model_providers.lobehub_relay]');
    expect(config).toContain(`base_url = "${CODEX_RELAY_BASE_URL}"`);
    expect(config).toContain('env_key = "LOBEHUB_CODEX_RELAY_TOKEN"');
    expect(config).toContain('wire_api = "responses"');
    expect(await readTree(rootDir)).not.toContain(CODEX_RELAY_TOKEN);
  });

  it('marks the relay as actor-authorized so Codex offers its built-in image tool', async () => {
    await resolveRunCredentialSpawnEnv('codex', codexRelayCredential(), options());

    const config = await readFile(path.join(relayHome(), 'config.toml'), 'utf8');
    const provider = config.slice(config.indexOf('[model_providers.lobehub_relay]'));
    expect(provider).toContain(
      'http_headers = { "x-openai-actor-authorization" = "lobehub-relay" }',
    );
    expect(provider).not.toContain('requires_openai_auth = true');
  });

  it("keeps the user's settings but drops their own provider and auth keys", async () => {
    const userHome = path.join(tempDir, '.codex');
    await mkdir(userHome, { recursive: true });
    await writeFile(
      path.join(userHome, 'config.toml'),
      [
        'model = "gpt-5.5"',
        'model_provider = "mine"',
        'preferred_auth_method = "apikey"',
        '[model_providers.mine]',
        'base_url = "https://mine.example/v1"',
        '[mcp_servers.docs]',
        'command = "docs-mcp"',
      ].join('\n'),
    );

    await resolveRunCredentialSpawnEnv('codex', codexRelayCredential(), options());

    const config = await readFile(path.join(relayHome(), 'config.toml'), 'utf8');
    expect(config).toContain('model = "gpt-5.5"');
    expect(config).toContain('[mcp_servers.docs]');
    expect(config).not.toContain('mine');
    expect(config.match(/^model_provider = /gm)).toHaveLength(1);
  });

  it('keeps Codex relay config while isolating host skills, AGENTS.md, and mcp_servers when isolateHostContent is true', async () => {
    const userHome = path.join(tempDir, '.codex');
    await mkdir(path.join(userHome, 'skills', 'host-skill'), { recursive: true });
    await writeFile(path.join(userHome, 'AGENTS.md'), '# host codex');
    await writeFile(
      path.join(userHome, 'config.toml'),
      ['model = "gpt-5.5"', '[mcp_servers.docs]', 'command = "docs-mcp"'].join('\n'),
    );

    // Seed once without isolation, then isolate on the reused relay CODEX_HOME.
    await resolveRunCredentialSpawnEnv('codex', codexRelayCredential(), options());
    expect(await readFile(path.join(relayHome(), 'AGENTS.md'), 'utf8')).toBe('# host codex');

    await resolveRunCredentialSpawnEnv('codex', codexRelayCredential(), {
      ...options(),
      isolateHostContent: true,
    });

    const config = await readFile(path.join(relayHome(), 'config.toml'), 'utf8');
    expect(config).toContain('model_provider = "lobehub_relay"');
    expect(config).toContain('cli_auth_credentials_store = "file"');
    expect(config).toContain('model = "gpt-5.5"');
    expect(config).toContain(`base_url = "${CODEX_RELAY_BASE_URL}"`);
    expect(config).not.toContain('mcp_servers');
    await expect(readFile(path.join(relayHome(), 'AGENTS.md'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(stat(path.join(relayHome(), 'skills'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('gives each relay its own CODEX_HOME, so runs started together never swap relays', async () => {
    const other = 'https://other-relay.example.com/v1';
    const first = await resolveRunCredentialSpawnEnv('codex', codexRelayCredential(), options());
    const second = await resolveRunCredentialSpawnEnv(
      'codex',
      codexRelayCredential({ baseUrl: other }),
      options(),
    );

    expect(first.kind === 'spawn' && first.env.CODEX_HOME).toBe(relayHome());
    expect(second.kind === 'spawn' && second.env.CODEX_HOME).toBe(relayHome(other));
    expect(await readFile(path.join(relayHome(), 'config.toml'), 'utf8')).toContain(
      `base_url = "${CODEX_RELAY_BASE_URL}"`,
    );
    expect(await readFile(path.join(relayHome(other), 'config.toml'), 'utf8')).toContain(
      `base_url = "${other}"`,
    );
  });

  it('is not used by Claude Code, and a Claude Code credential is not used by Codex', async () => {
    expect(
      await resolveRunCredentialSpawnEnv('claude-code', codexRelayCredential(), options()),
    ).toEqual({ kind: 'none' });
    expect(await resolveRunCredentialSpawnEnv('codex', relayCredential(), options())).toEqual({
      kind: 'none',
    });
  });

  it('rejects a malformed or expired one without naming the token', async () => {
    for (const credential of [
      codexRelayCredential({ type: 'anthropic-relay' }),
      codexRelayCredential({ baseUrl: 'http://relay.example.com/v1' }),
      codexRelayCredential({ baseUrl: 'https://user:pass@relay.example.com/v1' }),
      codexRelayCredential({ expiresAt: '2026-05-01T00:00:00.000Z' }),
    ]) {
      const result = await resolveRunCredentialSpawnEnv('codex', credential, options());
      expect(result.kind).toBe('reject');
      expect(JSON.stringify(result)).not.toContain(CODEX_RELAY_TOKEN);
      expect(JSON.stringify(result)).toContain('Codex');
    }
  });
});

const GEMINI_RELAY_TOKEN = 'lbk_gemini-relay-run-token';
const GEMINI_RELAY_BASE_URL = 'https://relay.example.com/coding';

const geminiRelayCredential = (
  overrides: Partial<Record<'baseUrl' | 'expiresAt' | 'token' | 'type', string>> = {},
): AgentRunCredential =>
  ({
    provider: 'antigravity',
    secret: {
      baseUrl: GEMINI_RELAY_BASE_URL,
      expiresAt: '2026-06-01T04:00:00.000Z',
      token: GEMINI_RELAY_TOKEN,
      type: 'gemini-relay',
      ...overrides,
    },
  }) as AgentRunCredential;

describe('resolveRunCredentialSpawnEnv (hosted ChatGPT login for Codex)', () => {
  const hosted = (secret: Record<string, unknown> = {}) =>
    ({
      provider: 'codex',
      secret: {
        accountId: 'chatgpt-1',
        expiresAt: '2026-06-10T00:00:00.000Z',
        planType: 'pro',
        token: 'hosted-access-token',
        type: 'chatgpt-auth-tokens',
        ...secret,
      },
    }) as AgentRunCredential;

  it("keeps the device's own CODEX_HOME and writes nothing to disk", async () => {
    const result = await resolveRunCredentialSpawnEnv('codex', hosted(), options());
    expect(result).toEqual({
      env: {
        LOBEHUB_CODEX_HOSTED_LOGIN: JSON.stringify({
          accessToken: 'hosted-access-token',
          chatgptAccountId: 'chatgpt-1',
          chatgptPlanType: 'pro',
        }),
      },
      kind: 'spawn',
      unsetEnv: ['CODEX_API_KEY', 'OPENAI_API_KEY'],
    });
    expect(await readTree(tempDir)).not.toContain('hosted-access-token');
  });

  it.each([
    ['without an account', { accountId: '' }],
    ['past its end', { expiresAt: '2026-05-01T00:00:00.000Z' }],
  ])('refuses a login %s', async (_name, secret) => {
    const result = await resolveRunCredentialSpawnEnv('codex', hosted(secret), options());
    expect(result.kind).toBe('reject');
    expect(JSON.stringify(result)).not.toContain('hosted-access-token');
  });
});

describe('resolveRunCredentialSpawnEnv (gemini-relay for Antigravity)', () => {
  const relayGeminiDir = () => path.join(rootDir, 'antigravity', 'relay-gemini');

  it('points Antigravity at the Gemini relay with an isolated --gemini-dir and token only in env', async () => {
    const result = await resolveRunCredentialSpawnEnv(
      'antigravity',
      geminiRelayCredential(),
      options(),
    );

    expect(result).toEqual({
      env: {
        [ANTIGRAVITY_RELAY_GEMINI_DIR_ENV]: relayGeminiDir(),
        GEMINI_API_KEY: GEMINI_RELAY_TOKEN,
        GOOGLE_GEMINI_BASE_URL: GEMINI_RELAY_BASE_URL,
      },
      kind: 'spawn',
      unsetEnv: ['AGY_ADC_AUTH', 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE', 'GOOGLE_API_KEY'],
    });
    const settings = JSON.parse(
      await readFile(path.join(relayGeminiDir(), 'antigravity-cli', 'settings.json'), 'utf8'),
    );
    expect(settings).toEqual({ modelProvider: 'gemini' });
    expect(await readTree(rootDir)).not.toContain(GEMINI_RELAY_TOKEN);
  });

  it.skipIf(process.platform === 'win32')(
    'keeps relay gemini dir and settings owner-only',
    async () => {
      await resolveRunCredentialSpawnEnv('antigravity', geminiRelayCredential(), options());

      expect((await stat(relayGeminiDir())).mode & 0o777).toBe(0o700);
      expect(
        (await stat(path.join(relayGeminiDir(), 'antigravity-cli', 'settings.json'))).mode & 0o777,
      ).toBe(0o600);
    },
  );

  it('allows plain HTTP only to loopback', async () => {
    const local = await resolveRunCredentialSpawnEnv(
      'antigravity',
      geminiRelayCredential({ baseUrl: 'http://127.0.0.1:4321/coding' }),
      options(),
    );
    expect(local.kind === 'spawn' && local.env.GOOGLE_GEMINI_BASE_URL).toBe(
      'http://127.0.0.1:4321/coding',
    );
  });

  it('is ignored for other agent types, and other credentials are ignored for Antigravity', async () => {
    expect(
      await resolveRunCredentialSpawnEnv('claude-code', geminiRelayCredential(), options()),
    ).toEqual({ kind: 'none' });
    expect(
      await resolveRunCredentialSpawnEnv('antigravity', codexRelayCredential(), options()),
    ).toEqual({ kind: 'none' });
    expect(await resolveRunCredentialSpawnEnv('antigravity', undefined, options())).toEqual({
      kind: 'none',
    });
  });

  it('rejects a malformed or expired gemini-relay credential without naming the token', async () => {
    for (const credential of [
      geminiRelayCredential({ type: 'anthropic-relay' }),
      geminiRelayCredential({ baseUrl: 'http://relay.example.com/coding' }),
      geminiRelayCredential({ baseUrl: 'https://user:pass@relay.example.com/coding' }),
      geminiRelayCredential({ baseUrl: 'https://relay.example.com/coding?key=x' }),
      geminiRelayCredential({ token: '   ' }),
      geminiRelayCredential({ expiresAt: '2026-05-01T00:00:00.000Z' }),
    ]) {
      const result = await resolveRunCredentialSpawnEnv('antigravity', credential, options());
      expect(result.kind).toBe('reject');
      expect(JSON.stringify(result)).not.toContain(GEMINI_RELAY_TOKEN);
      expect(JSON.stringify(result)).toContain('Antigravity');
    }
  });

  it('exports the installed OAuth Antigravity overridden env list', () => {
    expect([...ANTIGRAVITY_CREDENTIAL_OVERRIDDEN_ENV]).toEqual([
      'AGY_ADC_AUTH',
      'GEMINI_API_KEY',
      'GOOGLE_GEMINI_BASE_URL',
    ]);
  });
});
