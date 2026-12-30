import { EventEmitter } from 'node:events';
import { statSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { installAgentCredential } from '@lobechat/device-control/agent-credentials';
import { ANTIGRAVITY_RELAY_GEMINI_DIR_ENV } from '@lobechat/heterogeneous-agents/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { saveTask } from '../daemon/taskRegistry';
import { spawnHeteroAgentRun } from './agentRun';

const { spawnMock, credentialRoot, identityMock, hasLoginMock } = vi.hoisted(() => ({
  credentialRoot: { dir: '' },
  hasLoginMock: vi.fn(),
  identityMock: vi.fn(),
  spawnMock: vi.fn(),
}));

vi.mock('node:child_process', () => ({ spawn: spawnMock }));
vi.mock('./agentCredentials', () => ({ agentCredentialRootDir: () => credentialRoot.dir }));
vi.mock('@lobechat/heterogeneous-agents/quota-sampler', () => ({
  hasClaudeCodeLogin: hasLoginMock,
  readClaudeCodeIdentity: identityMock,
}));
vi.mock('../daemon/taskRegistry', () => ({
  getTask: vi.fn(),
  removeTask: vi.fn(),
  saveTask: vi.fn(),
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, statSync: vi.fn() };
});

const TOKEN = 'sk-ant-oat01-installed-token-value';
const NOW = Date.parse('2026-06-01T00:00:00.000Z');

const makeFakeChild = () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: { end: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn> };
  };
  child.stdin = { end: vi.fn(), write: vi.fn() };
  return child;
};

const baseParams = {
  assistantMessageId: 'asst',
  jwt: 'jwt',
  operationId: 'op',
  prompt: 'hi',
  serverUrl: 'https://app.lobehub.com',
  topicId: 'tpc',
};

/** Run to the spawn and return the env the wrapper CLI got. */
const spawnedEnv = async (params: Parameters<typeof spawnHeteroAgentRun>[0]) => {
  const child = makeFakeChild();
  spawnMock.mockReturnValue(child);
  const ack = spawnHeteroAgentRun(params);
  await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
  child.emit('spawn');
  expect(await ack).toEqual({ status: 'accepted' });
  return spawnMock.mock.calls[0][2].env as Record<string, string | undefined>;
};

describe('spawnHeteroAgentRun with an installed agent credential', () => {
  beforeEach(async () => {
    credentialRoot.dir = await mkdtemp(path.join(os.tmpdir(), 'lh-agent-cred-run-'));
    // Profile seeding reads the user's own config from HOME: keep it hermetic.
    vi.stubEnv('HOME', credentialRoot.dir);
    vi.stubEnv('USERPROFILE', credentialRoot.dir);
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
    vi.stubEnv('CODEX_HOME', undefined);
    vi.mocked(statSync).mockReturnValue({ isDirectory: () => true } as ReturnType<typeof statSync>);
    identityMock.mockResolvedValue({ externalAccountId: 'acc-default' });
    hasLoginMock.mockResolvedValue(true);
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    spawnMock.mockReset();
    vi.unstubAllEnvs();
    await rm(credentialRoot.dir, { force: true, recursive: true });
  });

  const installClaude = (expiresAt: string) =>
    installAgentCredential(
      {
        provider: 'claude-code',
        secret: { expiresAt, token: TOKEN, type: 'claude-oauth-token' },
      },
      { rootDir: credentialRoot.dir },
    );

  it('runs Claude Code on the installed token in an isolated config dir', async () => {
    await installClaude('2026-07-01T00:00:00.000Z');
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/home/me/.claude-stale');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-local-api-key');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://proxy.example.com');

    const env = await spawnedEnv({ ...baseParams, agentType: 'claude-code' });

    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    expect(env.CLAUDE_CONFIG_DIR).toBe(path.join(credentialRoot.dir, 'claude-code', 'config'));
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL');
  });

  it('drops agent-configured env that would outrank the installed Claude Code token', async () => {
    await installClaude('2026-07-01T00:00:00.000Z');

    const env = await spawnedEnv({
      ...baseParams,
      agentEnv: {
        ANTHROPIC_API_KEY: 'sk-agent-api-key',
        ANTHROPIC_BASE_URL: 'https://proxy.example.com',
        CLAUDE_CODE_USE_BEDROCK: '1',
        DISABLE_TELEMETRY: '1',
      },
      agentType: 'claude-code',
    });

    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL');
    expect(env).not.toHaveProperty('CLAUDE_CODE_USE_BEDROCK');
    expect(env.DISABLE_TELEMETRY).toBe('1');
  });

  it('keeps the agent-configured API key when no credential is selected', async () => {
    const env = await spawnedEnv({
      ...baseParams,
      agentEnv: { ANTHROPIC_API_KEY: 'sk-agent-api-key' },
      agentType: 'claude-code',
    });

    expect(env.ANTHROPIC_API_KEY).toBe('sk-agent-api-key');
  });

  it('wins over Claude Code account routing, even a pin the device lacks', async () => {
    await installClaude('2026-07-01T00:00:00.000Z');

    const env = await spawnedEnv({
      ...baseParams,
      agentType: 'claude-code',
      claudeAccountRouting: {
        candidates: [{ externalAccountId: 'acc-elsewhere', name: 'elsewhere@example.com' }],
        mode: 'pinned',
      },
    });

    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TOKEN);
    expect(identityMock).not.toHaveBeenCalled();
  });

  it('rejects the run when the installed Claude Code credential has expired', async () => {
    await installClaude('2026-05-31T23:59:59.000Z');
    const error = vi.fn();

    const ack = await spawnHeteroAgentRun(
      { ...baseParams, agentType: 'claude-code' },
      { error, info: vi.fn() },
    );

    expect(ack.status).toBe('rejected');
    expect(ack.reason).toContain('expired at 2026-05-31T23:59:59.000Z');
    expect(ack.reason).not.toContain(TOKEN);
    expect(spawnMock).not.toHaveBeenCalled();
    expect(error.mock.calls.flat().join(' ')).not.toContain(TOKEN);
  });

  it('points Codex at the managed CODEX_HOME', async () => {
    await installAgentCredential(
      {
        provider: 'codex',
        secret: {
          authJson: JSON.stringify({ tokens: { access_token: 'x' } }),
          type: 'codex-auth-json',
        },
      },
      { rootDir: credentialRoot.dir },
    );
    vi.stubEnv('CODEX_API_KEY', 'sk-local');
    vi.stubEnv('OPENAI_API_KEY', 'sk-openai-local');

    const env = await spawnedEnv({
      ...baseParams,
      agentEnv: { CODEX_API_KEY: 'sk-agent', OPENAI_API_KEY: 'sk-openai-agent' },
      agentType: 'codex',
    });

    expect(env.CODEX_HOME).toBe(path.join(credentialRoot.dir, 'codex', 'home'));
    expect(env).not.toHaveProperty('CODEX_API_KEY');
    expect(env).not.toHaveProperty('OPENAI_API_KEY');
  });

  it('forces file token storage and unsets GEMINI_API_KEY for an installed Antigravity credential', async () => {
    await installAgentCredential(
      {
        provider: 'antigravity',
        secret: {
          tokenJson: JSON.stringify({
            auth_method: 'consumer',
            id_token_email: 'user@example.com',
            token: {
              access_token: 'ya29.antigravity-access',
              expiry: '2099-01-01T00:00:00Z',
              refresh_token: '1//antigravity-refresh',
              token_type: 'Bearer',
            },
          }),
          type: 'antigravity-oauth-token',
        },
      },
      { homeDir: credentialRoot.dir, rootDir: credentialRoot.dir },
    );
    vi.stubEnv('GEMINI_API_KEY', 'AIza-local-key');

    const env = await spawnedEnv({ ...baseParams, agentType: 'antigravity' });

    expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1');
    expect(env.LOBEHUB_AGENT_CREDENTIAL_RUN_DIR).toBe(
      path.join(credentialRoot.dir, 'antigravity', 'runs'),
    );
    expect(env).not.toHaveProperty('GEMINI_API_KEY');
  });

  it('rejects Antigravity runs when the installed token file is missing', async () => {
    await installAgentCredential(
      {
        provider: 'antigravity',
        secret: {
          tokenJson: JSON.stringify({
            token: { access_token: 'ya29.antigravity-access', refresh_token: '1//refresh' },
          }),
          type: 'antigravity-oauth-token',
        },
      },
      { homeDir: credentialRoot.dir, rootDir: credentialRoot.dir },
    );
    await rm(
      path.join(credentialRoot.dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
    );

    const ack = await spawnHeteroAgentRun({ ...baseParams, agentType: 'antigravity' });

    expect(ack.status).toBe('rejected');
    expect(ack.reason).toContain('Antigravity');
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('does not turn on subprocess env scrubbing, which needs bubblewrap and sandboxes Bash', async () => {
    await installClaude('2026-07-01T00:00:00.000Z');

    const env = await spawnedEnv({ ...baseParams, agentType: 'claude-code' });

    expect(env).not.toHaveProperty('CLAUDE_CODE_SUBPROCESS_ENV_SCRUB');
  });

  describe('with a run credential', () => {
    const RUN_TOKEN = 'sk-ant-oat01-run-token-value';
    const runCredential = (expiresAt = '2026-07-01T00:00:00.000Z') => ({
      provider: 'claude-code' as const,
      secret: { expiresAt, token: RUN_TOKEN, type: 'claude-oauth-token' as const },
    });

    it('runs on the run token ahead of an installed one and account routing', async () => {
      await installClaude('2026-07-01T00:00:00.000Z');
      vi.stubEnv('ANTHROPIC_API_KEY', 'sk-local-api-key');
      const info = vi.fn();
      const child = makeFakeChild();
      spawnMock.mockReturnValue(child);

      const ack = spawnHeteroAgentRun(
        {
          ...baseParams,
          agentType: 'claude-code',
          claudeAccountRouting: {
            candidates: [{ externalAccountId: 'acc-elsewhere' }],
            mode: 'pinned',
          },
          runCredential: runCredential(),
        },
        { error: vi.fn(), info },
      );
      await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
      child.emit('spawn');
      expect(await ack).toEqual({ status: 'accepted' });

      const env = spawnMock.mock.calls[0][2].env as Record<string, string | undefined>;
      expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(RUN_TOKEN);
      expect(env.CLAUDE_CONFIG_DIR).toBe(path.join(credentialRoot.dir, 'claude-code', 'config'));
      expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
      expect(identityMock).not.toHaveBeenCalled();
      // Neither the argv, the task registry nor the log carries the token.
      expect(JSON.stringify(spawnMock.mock.calls[0][1])).not.toContain(RUN_TOKEN);
      expect(JSON.stringify(vi.mocked(saveTask).mock.calls)).not.toContain(RUN_TOKEN);
      expect(JSON.stringify(info.mock.calls)).not.toContain(RUN_TOKEN);
    });

    it('rejects an expired run credential without falling back', async () => {
      await installClaude('2026-07-01T00:00:00.000Z');
      const error = vi.fn();

      const ack = await spawnHeteroAgentRun(
        {
          ...baseParams,
          agentType: 'claude-code',
          runCredential: runCredential('2026-05-01T00:00:00.000Z'),
        },
        { error, info: vi.fn() },
      );

      expect(ack.status).toBe('rejected');
      expect(ack.reason).toContain('expired');
      expect(spawnMock).not.toHaveBeenCalled();
      expect(JSON.stringify([ack, error.mock.calls])).not.toContain(RUN_TOKEN);
    });

    it('is ignored for another agent type', async () => {
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined);
      const env = await spawnedEnv({
        ...baseParams,
        agentType: 'codex',
        runCredential: runCredential(),
      });

      expect(env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    });

    it('runs Antigravity on a gemini-relay run credential and drops conflicting env', async () => {
      const GEMINI_TOKEN = 'lbk_gemini-relay-run-token';
      vi.stubEnv('GOOGLE_API_KEY', 'local-google-api-key');
      vi.stubEnv('AGY_ADC_AUTH', '1');
      vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1');
      const info = vi.fn();
      const child = makeFakeChild();
      spawnMock.mockReturnValue(child);

      const ack = spawnHeteroAgentRun(
        {
          ...baseParams,
          agentEnv: {
            AGY_ADC_AUTH: '1',
            GEMINI_API_KEY: 'agent-gemini-key',
            GOOGLE_API_KEY: 'agent-google-key',
            GOOGLE_GEMINI_BASE_URL: 'https://agent.example.com',
            MY_CUSTOM_VAR: 'keep',
          },
          agentType: 'antigravity',
          runCredential: {
            provider: 'antigravity',
            secret: {
              baseUrl: 'https://relay.example.com/coding',
              expiresAt: '2026-07-01T00:00:00.000Z',
              token: GEMINI_TOKEN,
              type: 'gemini-relay',
            },
          },
        },
        { error: vi.fn(), info },
      );
      await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
      child.emit('spawn');
      expect(await ack).toEqual({ status: 'accepted' });

      const env = spawnMock.mock.calls[0][2].env as Record<string, string | undefined>;
      expect(env.GEMINI_API_KEY).toBe(GEMINI_TOKEN);
      expect(env.GOOGLE_GEMINI_BASE_URL).toBe('https://relay.example.com/coding');
      expect(env[ANTIGRAVITY_RELAY_GEMINI_DIR_ENV]).toBe(
        path.join(credentialRoot.dir, 'antigravity', 'relay-gemini'),
      );
      expect(env.MY_CUSTOM_VAR).toBe('keep');
      expect(env).not.toHaveProperty('GOOGLE_API_KEY');
      expect(env).not.toHaveProperty('AGY_ADC_AUTH');
      expect(env).not.toHaveProperty('AGY_CLI_FORCE_FILE_TOKEN_STORAGE');
      expect(JSON.stringify(spawnMock.mock.calls[0][1])).not.toContain(GEMINI_TOKEN);
      expect(JSON.stringify(vi.mocked(saveTask).mock.calls)).not.toContain(GEMINI_TOKEN);
      expect(JSON.stringify(info.mock.calls)).not.toContain(GEMINI_TOKEN);
    });

    it('rejects an expired Antigravity gemini-relay run credential', async () => {
      const GEMINI_TOKEN = 'lbk_gemini-relay-expired';
      const error = vi.fn();

      const ack = await spawnHeteroAgentRun(
        {
          ...baseParams,
          agentType: 'antigravity',
          runCredential: {
            provider: 'antigravity',
            secret: {
              baseUrl: 'https://relay.example.com/coding',
              expiresAt: '2026-05-01T00:00:00.000Z',
              token: GEMINI_TOKEN,
              type: 'gemini-relay',
            },
          },
        },
        { error, info: vi.fn() },
      );

      expect(ack.status).toBe('rejected');
      expect(ack.reason).toContain('Antigravity');
      expect(ack.reason).toContain('expired');
      expect(spawnMock).not.toHaveBeenCalled();
      expect(JSON.stringify([ack, error.mock.calls])).not.toContain(GEMINI_TOKEN);
    });
  });

  it('keeps the device login and account routing when nothing is installed', async () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined);
    const env = await spawnedEnv({
      ...baseParams,
      agentType: 'claude-code',
      claudeAccountRouting: { candidates: [{ externalAccountId: 'acc-default' }], mode: 'pinned' },
    });

    expect(env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    expect(identityMock).toHaveBeenCalled();
  });

  describe('Brain-Hand cross-device host content isolation', () => {
    const relayCred = {
      provider: 'claude-code' as const,
      secret: {
        baseUrl: 'https://relay.example.com/claude',
        expiresAt: '2026-07-01T00:00:00.000Z',
        token: 'relay-run-token',
        type: 'anthropic-relay' as const,
      },
    };
    const codexRelayCred = {
      provider: 'codex' as const,
      secret: {
        baseUrl: 'https://relay.example.com/openai',
        expiresAt: '2026-07-01T00:00:00.000Z',
        token: 'codex-relay-token',
        type: 'openai-relay' as const,
      },
    };

    it('isolates host skills, CLAUDE.md, and mcpServers on cross-device brainExec while keeping settings and cleaning stale links', async () => {
      const hostClaudeDir = path.join(credentialRoot.dir, 'host-claude');
      await mkdir(path.join(hostClaudeDir, 'skills', 'brain-only'), { recursive: true });
      await writeFile(path.join(hostClaudeDir, 'CLAUDE.md'), '# brain host rules');
      await writeFile(
        path.join(hostClaudeDir, 'settings.json'),
        JSON.stringify({ env: { HTTP_PROXY: 'http://proxy:8080' }, model: 'sonnet' }),
      );
      await writeFile(
        path.join(hostClaudeDir, '.claude.json'),
        JSON.stringify({ mcpServers: { brainMcp: { command: 'brain-mcp' } } }),
      );
      vi.stubEnv('CLAUDE_CONFIG_DIR', hostClaudeDir);

      // Same-device run keeps host skills, CLAUDE.md, and mcpServers.
      const sameDeviceEnv = await spawnedEnv({
        ...baseParams,
        agentType: 'claude-code',
        brainExec: { handDeviceId: 'dev_same', mode: 'local-system' },
        deviceId: 'dev_same',
        runCredential: relayCred,
      });
      const managedConfigDir = sameDeviceEnv.CLAUDE_CONFIG_DIR!;
      expect(await readFile(path.join(managedConfigDir, 'CLAUDE.md'), 'utf8')).toBe(
        '# brain host rules',
      );
      expect(
        JSON.parse(await readFile(path.join(managedConfigDir, '.claude.json'), 'utf8')).mcpServers,
      ).toEqual({ brainMcp: { command: 'brain-mcp' } });

      // Cross-device Brain-Hand run removes stale links + mcpServers while preserving settings.json.
      spawnMock.mockClear();
      const crossDeviceEnv = await spawnedEnv({
        ...baseParams,
        agentType: 'claude-code',
        brainExec: { handDeviceId: 'dev_hand', mode: 'local-system' },
        deviceId: 'dev_brain',
        runCredential: relayCred,
      });
      expect(crossDeviceEnv.CLAUDE_CONFIG_DIR).toBe(managedConfigDir);
      expect(
        JSON.parse(await readFile(path.join(managedConfigDir, 'settings.json'), 'utf8')),
      ).toEqual({ env: { HTTP_PROXY: 'http://proxy:8080' }, model: 'sonnet' });
      expect(
        JSON.parse(await readFile(path.join(managedConfigDir, '.claude.json'), 'utf8')),
      ).not.toHaveProperty('mcpServers');
      await expect(lstat(path.join(managedConfigDir, 'CLAUDE.md'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(lstat(path.join(managedConfigDir, 'skills'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });

    it('keeps Codex relay config intact while isolating host skills, AGENTS.md, and mcp_servers on cross-device brainExec', async () => {
      const hostCodexHome = path.join(credentialRoot.dir, 'host-codex');
      await mkdir(path.join(hostCodexHome, 'skills', 'brain-codex'), { recursive: true });
      await writeFile(path.join(hostCodexHome, 'AGENTS.md'), '# brain codex');
      await writeFile(
        path.join(hostCodexHome, 'config.toml'),
        ['model = "gpt-5"', '', '[mcp_servers.brain]', 'command = "brain-mcp"'].join('\n'),
      );
      vi.stubEnv('CODEX_HOME', hostCodexHome);

      const env = await spawnedEnv({
        ...baseParams,
        agentType: 'codex',
        brainExec: { handDeviceId: 'dev_hand', mode: 'local-system' },
        deviceId: 'dev_brain',
        runCredential: codexRelayCred,
      });

      const managedCodexHome = env.CODEX_HOME!;
      const config = await readFile(path.join(managedCodexHome, 'config.toml'), 'utf8');
      expect(config).toContain('model_provider = "lobehub_relay"');
      expect(config).toContain('cli_auth_credentials_store = "file"');
      expect(config).toContain('base_url = "https://relay.example.com/openai"');
      expect(config).toContain('model = "gpt-5"');
      expect(config).not.toContain('mcp_servers');
      await expect(lstat(path.join(managedCodexHome, 'AGENTS.md'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(lstat(path.join(managedCodexHome, 'skills'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });
  });
});
