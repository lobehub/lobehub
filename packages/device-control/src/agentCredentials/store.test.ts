import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveAgentCredentialSpawnEnv } from './spawnEnv';
import {
  installAgentCredential,
  readInstalledAgentCredential,
  removeAgentCredential,
} from './store';

const TOKEN = 'sk-ant-oat01-secret-token-value';
const AUTH_JSON = JSON.stringify({
  tokens: { access_token: 'codex-access-token-value', refresh_token: 'codex-refresh-value' },
});
const AGY_ACCESS = 'ya29.antigravity-access-token-secret';
const AGY_REFRESH = '1//antigravity-refresh-token-secret';
const AGY_TOKEN_JSON = JSON.stringify({
  auth_method: 'consumer',
  id_token_email: 'user@example.com',
  token: {
    access_token: AGY_ACCESS,
    expiry: '2099-01-01T00:00:00Z',
    refresh_token: AGY_REFRESH,
    token_type: 'Bearer',
  },
});
const NOW = Date.parse('2026-06-01T00:00:00.000Z');
const posix = process.platform !== 'win32';

let tempDir: string;
let rootDir: string;
const options = () => ({ homeDir: tempDir, now: () => NOW, rootDir });
/** Seeding reads the user's config from here, never the real home. */
const spawnOptions = () => ({ ...options(), homeDir: tempDir, inheritedEnv: {} });

const claudeDir = () => path.join(rootDir, 'claude-code');
const codexDir = () => path.join(rootDir, 'codex');
const agyDir = () => path.join(rootDir, 'antigravity');
const agyConfigDir = () => path.join(tempDir, '.gemini', 'antigravity-cli');
const agyTokenFile = () => path.join(agyConfigDir(), 'antigravity-oauth-token');

const claudeParams = (expiresAt = '2026-07-01T00:00:00Z') => ({
  provider: 'claude-code',
  secret: { expiresAt, token: TOKEN, type: 'claude-oauth-token' },
});
const codexParams = { provider: 'codex', secret: { authJson: AUTH_JSON, type: 'codex-auth-json' } };
const agyParams = (tokenJson = AGY_TOKEN_JSON) => ({
  provider: 'antigravity',
  secret: { tokenJson, type: 'antigravity-oauth-token' },
});

const mode = async (target: string) => (await stat(target)).mode & 0o777;
const exists = (target: string) =>
  stat(target).then(
    () => true,
    () => false,
  );

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'lh-agent-cred-'));
  rootDir = path.join(tempDir, 'agent-credentials');
});

afterEach(async () => {
  await rm(tempDir, { force: true, recursive: true });
});

describe('installAgentCredential', () => {
  it('stores the Claude Code token owner-only and returns no secret', async () => {
    const result = await installAgentCredential(claudeParams(), options());
    expect(result).toEqual({ installed: true, provider: 'claude-code' });

    const metadataFile = path.join(claudeDir(), 'credential.json');
    const stored = JSON.parse(await readFile(metadataFile, 'utf8'));
    expect(stored).toMatchObject({
      expiresAt: '2026-07-01T00:00:00.000Z',
      provider: 'claude-code',
      token: TOKEN,
    });
    if (posix) {
      expect(await mode(rootDir)).toBe(0o700);
      expect(await mode(claudeDir())).toBe(0o700);
      expect(await mode(path.join(claudeDir(), 'config'))).toBe(0o700);
      expect(await mode(metadataFile)).toBe(0o600);
    }
  });

  it('writes the Codex auth.json into a managed CODEX_HOME owner-only', async () => {
    await installAgentCredential(codexParams, options());

    const authFile = path.join(codexDir(), 'home', 'auth.json');
    expect(await readFile(authFile, 'utf8')).toBe(AUTH_JSON);
    if (posix) {
      expect(await mode(path.join(codexDir(), 'home'))).toBe(0o700);
      expect(await mode(authFile)).toBe(0o600);
    }
  });

  it('replaces an earlier credential', async () => {
    await installAgentCredential(claudeParams('2026-06-15T00:00:00Z'), options());
    await installAgentCredential(claudeParams('2026-08-01T00:00:00Z'), options());

    const installed = await readInstalledAgentCredential('claude-code', options());
    expect(installed).toMatchObject({ expiresAt: '2026-08-01T00:00:00.000Z', status: 'installed' });
  });

  it('leaves no Codex secret behind when a first install fails half-way', async () => {
    // A directory where the metadata file goes makes its write fail.
    await mkdir(path.join(codexDir(), 'credential.json'), { recursive: true });

    await expect(installAgentCredential(codexParams, options())).rejects.toThrow();
    expect(await exists(path.join(codexDir(), 'home', 'auth.json'))).toBe(false);
  });

  it('keeps the earlier Codex login when a replacement fails half-way', async () => {
    await installAgentCredential(codexParams, options());
    // A directory where the metadata file goes makes the replacement's write fail.
    await rm(path.join(codexDir(), 'credential.json'));
    await mkdir(path.join(codexDir(), 'credential.json'));
    const replacement = JSON.stringify({ tokens: { access_token: 'replacement-token' } });

    await expect(
      installAgentCredential(
        { provider: 'codex', secret: { authJson: replacement, type: 'codex-auth-json' } },
        options(),
      ),
    ).rejects.toThrow();
    expect(await readFile(path.join(codexDir(), 'home', 'auth.json'), 'utf8')).toBe(AUTH_JSON);
  });

  it('writes the Antigravity oauth token owner-only, cleans stale unified files, and keeps secrets out of metadata', async () => {
    await mkdir(agyConfigDir(), { recursive: true });
    const unified = path.join(agyConfigDir(), 'antigravity-oauth-token-unified');
    const unifiedSession = path.join(agyConfigDir(), 'antigravity-oauth-token-unified-session');
    await writeFile(unified, 'stale-unified');
    await writeFile(unifiedSession, 'stale-session');

    const result = await installAgentCredential(agyParams(), options());
    expect(result).toEqual({ installed: true, provider: 'antigravity' });

    expect(await readFile(agyTokenFile(), 'utf8')).toBe(AGY_TOKEN_JSON);
    expect(await exists(unified)).toBe(false);
    expect(await exists(unifiedSession)).toBe(false);

    const metadataRaw = await readFile(path.join(agyDir(), 'credential.json'), 'utf8');
    expect(metadataRaw).not.toContain(AGY_ACCESS);
    expect(metadataRaw).not.toContain(AGY_REFRESH);
    expect(JSON.parse(metadataRaw)).toMatchObject({
      expiresAt: '2099-01-01T00:00:00.000Z',
      installId: expect.any(String),
      provider: 'antigravity',
      version: 1,
    });
    if (posix) {
      expect(await mode(agyConfigDir())).toBe(0o700);
      expect(await mode(agyTokenFile())).toBe(0o600);
      expect(await mode(path.join(agyDir(), 'credential.json'))).toBe(0o600);
    }
  });

  it('leaves no Antigravity token file behind when a first install fails half-way', async () => {
    await mkdir(path.join(agyDir(), 'credential.json'), { recursive: true });

    await expect(installAgentCredential(agyParams(), options())).rejects.toThrow();
    expect(await exists(agyTokenFile())).toBe(false);
  });

  it('keeps the earlier Antigravity login when a replacement fails half-way', async () => {
    await installAgentCredential(agyParams(), options());
    await rm(path.join(agyDir(), 'credential.json'));
    await mkdir(path.join(agyDir(), 'credential.json'));
    const replacement = JSON.stringify({
      id_token_email: 'other@example.com',
      token: { access_token: 'other-access', refresh_token: 'other-refresh' },
    });

    await expect(installAgentCredential(agyParams(replacement), options())).rejects.toThrow();
    expect(await readFile(agyTokenFile(), 'utf8')).toBe(AGY_TOKEN_JSON);
  });

  it.each([
    [{ provider: 'gemini', secret: { token: TOKEN, type: 'claude-oauth-token' } }, 'provider'],
    [{ provider: 'codex', secret: claudeParams().secret }, 'codex-auth-json'],
    [{ provider: 'antigravity', secret: codexParams.secret }, 'antigravity-oauth-token'],
    [{ provider: 'claude-code', secret: { ...claudeParams().secret, expiresAt: 'soon' } }, 'ISO'],
    [{ provider: 'claude-code', secret: { ...claudeParams().secret, token: ' ' } }, 'token'],
    [
      { provider: 'codex', secret: { authJson: `{"tokens": "${TOKEN}"`, type: 'codex-auth-json' } },
      'JSON',
    ],
    [agyParams(`{"token": "${TOKEN}"`), 'JSON'],
    [agyParams(JSON.stringify({ token: { access_token: TOKEN } })), 'refresh_token'],
    [agyParams(JSON.stringify({ token: { refresh_token: TOKEN } })), 'access_token'],
    [
      agyParams(
        JSON.stringify({
          token: { access_token: TOKEN, expiry: 'not-a-date', refresh_token: AGY_REFRESH },
        }),
      ),
      'ISO',
    ],
    [
      agyParams(
        JSON.stringify({
          id_token_email: 123,
          token: { access_token: TOKEN, refresh_token: AGY_REFRESH },
        }),
      ),
      'id_token_email',
    ],
    [
      agyParams(
        JSON.stringify({
          pad: 'a'.repeat(70_000),
          token: { access_token: TOKEN, refresh_token: AGY_REFRESH },
        }),
      ),
      '65536',
    ],
  ])('rejects invalid params without echoing the secret (%#)', async (params, field) => {
    const error = await installAgentCredential(params, options()).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(field);
    expect((error as Error).message).not.toContain(TOKEN);
    expect((error as Error).message).not.toContain(AGY_REFRESH);
  });
});

describe('removeAgentCredential', () => {
  it('deletes only the secrets, keeps the profile, then reports nothing to remove', async () => {
    await installAgentCredential(codexParams, options());
    const session = path.join(codexDir(), 'home', 'sessions', 'run.jsonl');
    await mkdir(path.dirname(session), { recursive: true });
    await writeFile(session, '{}');

    expect(await removeAgentCredential({ provider: 'codex' }, options())).toEqual({
      removed: true,
    });
    expect(await exists(path.join(codexDir(), 'home', 'auth.json'))).toBe(false);
    expect(await exists(path.join(codexDir(), 'credential.json'))).toBe(false);
    expect(await exists(session)).toBe(true);
    expect(await readInstalledAgentCredential('codex', options())).toEqual({ status: 'missing' });

    expect(await removeAgentCredential({ provider: 'codex' }, options())).toEqual({
      removed: false,
    });
  });

  it('keeps the Claude Code profile (transcripts, memory)', async () => {
    await installAgentCredential(claudeParams(), options());
    const transcript = path.join(claudeDir(), 'config', 'projects', 'p', 't.jsonl');
    await mkdir(path.dirname(transcript), { recursive: true });
    await writeFile(transcript, '{}');

    expect(await removeAgentCredential({ provider: 'claude-code' }, options())).toEqual({
      removed: true,
    });
    expect(await exists(transcript)).toBe(true);
    expect((await resolveAgentCredentialSpawnEnv('claude-code', spawnOptions())).kind).toBe('none');
  });

  it('removes both the Antigravity store dir and oauth token files idempotently', async () => {
    await installAgentCredential(agyParams(), options());
    const unified = path.join(agyConfigDir(), 'antigravity-oauth-token-unified');
    const unifiedSession = path.join(agyConfigDir(), 'antigravity-oauth-token-unified-session');
    await writeFile(unified, 'stale-unified');
    await writeFile(unifiedSession, 'stale-session');

    expect(await removeAgentCredential({ provider: 'antigravity' }, options())).toEqual({
      removed: true,
    });
    expect(await exists(agyDir())).toBe(false);
    expect(await exists(agyTokenFile())).toBe(false);
    expect(await exists(unified)).toBe(false);
    expect(await exists(unifiedSession)).toBe(false);
    expect(await readInstalledAgentCredential('antigravity', options())).toEqual({
      status: 'missing',
    });

    expect(await removeAgentCredential({ provider: 'antigravity' }, options())).toEqual({
      removed: false,
    });
  });

  it('does not delete a local Antigravity token when nothing was installed by LobeHub', async () => {
    await mkdir(agyConfigDir(), { recursive: true });
    await writeFile(agyTokenFile(), AGY_TOKEN_JSON);

    expect(await removeAgentCredential({ provider: 'antigravity' }, options())).toEqual({
      removed: false,
    });
    expect(await readFile(agyTokenFile(), 'utf8')).toBe(AGY_TOKEN_JSON);
  });

  it('is a no-op on a device that never stored anything', async () => {
    expect(await removeAgentCredential({ provider: 'claude-code' }, options())).toEqual({
      removed: false,
    });
  });
});

describe('resolveAgentCredentialSpawnEnv', () => {
  it('ignores agents and providers without an installed credential', async () => {
    expect(await resolveAgentCredentialSpawnEnv('claude-code', spawnOptions())).toEqual({
      kind: 'none',
    });
    expect(await resolveAgentCredentialSpawnEnv('antigravity', spawnOptions())).toEqual({
      kind: 'none',
    });
    expect(await resolveAgentCredentialSpawnEnv('kimi-code', spawnOptions())).toEqual({
      kind: 'none',
    });
  });

  it('forces file token storage and unsets API/ADC env vars for an installed Antigravity credential', async () => {
    await installAgentCredential(agyParams(), options());

    expect(await resolveAgentCredentialSpawnEnv('antigravity', spawnOptions())).toEqual({
      env: {
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
        LOBEHUB_AGENT_CREDENTIAL_RUN_DIR: path.join(agyDir(), 'runs'),
      },
      kind: 'spawn',
      unsetEnv: ['AGY_ADC_AUTH', 'GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL'],
    });
  });

  it('rejects an Antigravity install when its token file is missing or damaged', async () => {
    await installAgentCredential(agyParams(), options());
    await rm(agyTokenFile());
    expect((await resolveAgentCredentialSpawnEnv('antigravity', spawnOptions())).kind).toBe(
      'reject',
    );

    await writeFile(agyTokenFile(), '{broken-json');
    expect((await resolveAgentCredentialSpawnEnv('antigravity', spawnOptions())).kind).toBe(
      'reject',
    );
  });

  it('rejects an expired Claude Code credential without naming the token', async () => {
    await installAgentCredential(claudeParams('2026-05-01T00:00:00Z'), options());

    const result = await resolveAgentCredentialSpawnEnv('claude-code', spawnOptions());
    expect(result.kind).toBe('reject');
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('rejects a Codex install that lost its auth.json', async () => {
    await installAgentCredential(codexParams, options());
    await rm(path.join(codexDir(), 'home', 'auth.json'));

    expect((await resolveAgentCredentialSpawnEnv('codex', spawnOptions())).kind).toBe('reject');
  });

  it('rejects a Codex auth.json without its metadata instead of ignoring it', async () => {
    await installAgentCredential(codexParams, options());
    await rm(path.join(codexDir(), 'credential.json'));

    expect(await readInstalledAgentCredential('codex', options())).toEqual({ status: 'invalid' });
    expect((await resolveAgentCredentialSpawnEnv('codex', spawnOptions())).kind).toBe('reject');
  });
});
