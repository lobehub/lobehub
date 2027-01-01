import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkAgentCredential } from './check';
import { installAgentCredential } from './store';

const TOKEN = 'sk-ant-oat01-secret-token-value';
const ACCESS = 'codex-access-token-value';
const AGY_ACCESS = 'ya29.antigravity-access-token-value';
const AGY_REFRESH = '1//antigravity-refresh-token-value';
const NOW = Date.parse('2026-06-01T00:00:00.000Z');

let tempDir: string;
let rootDir: string;

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  });

const installClaude = (expiresAt = '2026-07-01T00:00:00.000Z') =>
  installAgentCredential(
    { provider: 'claude-code', secret: { expiresAt, token: TOKEN, type: 'claude-oauth-token' } },
    { rootDir },
  );

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'lh-agent-cred-check-'));
  rootDir = path.join(tempDir, 'agent-credentials');
});

afterEach(async () => {
  await rm(tempDir, { force: true, recursive: true });
});

describe('checkAgentCredential', () => {
  it('reports a missing credential without calling the provider', async () => {
    const fetch = vi.fn();
    const result = await checkAgentCredential(
      { provider: 'claude-code' },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result).toMatchObject({
      checkedAt: '2026-06-01T00:00:00.000Z',
      installed: false,
      ok: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('confirms a Claude Code token with a token-count call that runs no model', async () => {
    await installClaude();
    const fetch = vi.fn(async () => jsonResponse(200, { input_tokens: 9 }));

    const result = await checkAgentCredential(
      { provider: 'claude-code' },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result).toEqual({
      checkedAt: '2026-06-01T00:00:00.000Z',
      expiresAt: '2026-07-01T00:00:00.000Z',
      installed: true,
      ok: true,
    });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages/count_tokens');
    expect(init.headers).toMatchObject({
      'Authorization': `Bearer ${TOKEN}`,
      'anthropic-beta': 'oauth-2025-04-20',
    });
  });

  it('returns the reason on 401 and never the token', async () => {
    await installClaude();
    const fetch = vi.fn(async () =>
      jsonResponse(401, {
        error: { message: `Invalid bearer token ${TOKEN}`, type: 'authentication_error' },
      }),
    );

    const result = await checkAgentCredential(
      { provider: 'claude-code' },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result.ok).toBe(false);
    expect(result.installed).toBe(true);
    expect(result.reason).toContain('HTTP 401');
    expect(result.reason).not.toContain(TOKEN);
  });

  it('treats another 4xx as authenticated but inconclusive, not a broken token', async () => {
    await installClaude();
    const fetch = vi.fn(async () =>
      jsonResponse(404, { error: { message: 'model not found', type: 'not_found_error' } }),
    );

    const result = await checkAgentCredential(
      { provider: 'claude-code' },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result.ok).toBe(true);
    expect(result.reason).toContain('inconclusive');
    expect(result.reason).toContain('HTTP 404');
  });

  it('keeps 403 as a failed check', async () => {
    await installClaude();
    const fetch = vi.fn(async () => jsonResponse(403, { error: { message: 'forbidden' } }));

    const result = await checkAgentCredential(
      { provider: 'claude-code' },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result).toMatchObject({ installed: true, ok: false });
  });

  it('reports an expired Claude Code token without a network call', async () => {
    await installClaude('2026-05-01T00:00:00.000Z');
    const fetch = vi.fn();

    const result = await checkAgentCredential(
      { provider: 'claude-code' },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result).toMatchObject({ expiresAt: '2026-05-01T00:00:00.000Z', ok: false });
    expect(result.reason).toContain('expired');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('confirms a Codex login through the usage endpoint', async () => {
    await installAgentCredential(
      {
        provider: 'codex',
        secret: {
          authJson: JSON.stringify({ tokens: { access_token: ACCESS, account_id: 'acct-1' } }),
          type: 'codex-auth-json',
        },
      },
      { rootDir },
    );
    const fetch = vi.fn(async () => jsonResponse(200, { rate_limit: {} }));

    const result = await checkAgentCredential(
      { provider: 'codex' },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result).toMatchObject({ installed: true, ok: true });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://chatgpt.com/backend-api/wham/usage');
    expect(init.headers).toMatchObject({
      'Authorization': `Bearer ${ACCESS}`,
      'ChatGPT-Account-Id': 'acct-1',
    });
  });

  it('flags a rejected Codex login and notes a refreshable expired access token', async () => {
    const expiredJwt = `h.${Buffer.from(JSON.stringify({ exp: NOW / 1000 - 60 })).toString('base64url')}.s`;
    await installAgentCredential(
      {
        provider: 'codex',
        secret: {
          authJson: JSON.stringify({
            tokens: { access_token: expiredJwt, refresh_token: 'r-123456789' },
          }),
          type: 'codex-auth-json',
        },
      },
      { rootDir },
    );
    const fetch = vi.fn(async () => jsonResponse(401, { detail: 'Unauthorized' }));

    const result = await checkAgentCredential(
      { provider: 'codex' },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('HTTP 401');
    expect(result.reason).toContain('refresh token');
    expect(result.reason).not.toContain(expiredJwt);
  });

  it('confirms an Antigravity login via Google userinfo with zero quota spent', async () => {
    await installAgentCredential(
      {
        provider: 'antigravity',
        secret: {
          tokenJson: JSON.stringify({
            auth_method: 'consumer',
            id_token_email: 'user@example.com',
            token: {
              access_token: AGY_ACCESS,
              expiry: '2026-07-01T00:00:00.000Z',
              refresh_token: AGY_REFRESH,
              token_type: 'Bearer',
            },
          }),
          type: 'antigravity-oauth-token',
        },
      },
      { homeDir: tempDir, rootDir },
    );
    const fetch = vi.fn(async () => jsonResponse(200, { email: 'user@example.com', sub: '123' }));

    const result = await checkAgentCredential(
      { provider: 'antigravity' },
      { fetch, homeDir: tempDir, now: () => NOW, rootDir },
    );

    expect(result).toEqual({
      checkedAt: '2026-06-01T00:00:00.000Z',
      expiresAt: '2026-07-01T00:00:00.000Z',
      installed: true,
      ok: true,
    });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://www.googleapis.com/oauth2/v3/userinfo');
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${AGY_ACCESS}` });
  });

  it('scrubs Antigravity tokens from a rejected probe', async () => {
    await installAgentCredential(
      {
        provider: 'antigravity',
        secret: {
          tokenJson: JSON.stringify({
            token: {
              access_token: AGY_ACCESS,
              expiry: '2026-07-01T00:00:00.000Z',
              refresh_token: AGY_REFRESH,
            },
          }),
          type: 'antigravity-oauth-token',
        },
      },
      { homeDir: tempDir, rootDir },
    );
    const fetch = vi.fn(async () =>
      jsonResponse(401, {
        error: 'invalid_token',
        error_description: `Bad access ${AGY_ACCESS} / refresh ${AGY_REFRESH}`,
      }),
    );

    const result = await checkAgentCredential(
      { provider: 'antigravity' },
      { fetch, homeDir: tempDir, now: () => NOW, rootDir },
    );

    expect(result).toMatchObject({ installed: true, ok: false });
    expect(result.reason).toContain('HTTP 401');
    expect(result.reason).not.toContain(AGY_ACCESS);
    expect(result.reason).not.toContain(AGY_REFRESH);
    expect(result.reason).not.toContain('refresh token on its next run');
  });

  it('notes refresh recovery when an Antigravity access token is expired and has a refresh token', async () => {
    await installAgentCredential(
      {
        provider: 'antigravity',
        secret: {
          tokenJson: JSON.stringify({
            token: {
              access_token: AGY_ACCESS,
              expiry: '2026-05-31T23:59:00.000Z',
              refresh_token: AGY_REFRESH,
            },
          }),
          type: 'antigravity-oauth-token',
        },
      },
      { homeDir: tempDir, rootDir },
    );
    const fetch = vi.fn(async () =>
      jsonResponse(401, { error: 'invalid_token', error_description: 'Invalid Credentials' }),
    );

    const result = await checkAgentCredential(
      { provider: 'antigravity' },
      { fetch, homeDir: tempDir, now: () => NOW, rootDir },
    );

    expect(result).toMatchObject({ installed: true, ok: false });
    expect(result.reason).toContain('HTTP 401');
    expect(result.reason).toContain(
      'The access token expired at 2026-05-31T23:59:00.000Z; Antigravity renews it from the stored refresh token on its next run, so this may recover.',
    );
    expect(result.reason).not.toContain(AGY_ACCESS);
    expect(result.reason).not.toContain(AGY_REFRESH);
  });

  it('reports an unreadable Antigravity token file without calling the provider', async () => {
    await installAgentCredential(
      {
        provider: 'antigravity',
        secret: {
          tokenJson: JSON.stringify({
            token: { access_token: AGY_ACCESS, refresh_token: AGY_REFRESH },
          }),
          type: 'antigravity-oauth-token',
        },
      },
      { homeDir: tempDir, rootDir },
    );
    await writeFile(
      path.join(tempDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
      '{broken',
    );
    const fetch = vi.fn();

    const result = await checkAgentCredential(
      { provider: 'antigravity' },
      { fetch, homeDir: tempDir, now: () => NOW, rootDir },
    );

    expect(result).toMatchObject({ installed: true, ok: false });
    expect(result.reason).toContain('unreadable');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not leak the token when the network call itself fails', async () => {
    await installClaude();
    const fetch = vi.fn(async () => {
      throw new Error(`connect failed for Bearer ${TOKEN}`);
    });

    const result = await checkAgentCredential(
      { provider: 'claude-code' },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result.ok).toBe(false);
    expect(result.reason).not.toContain(TOKEN);
  });
});

describe('checkAgentCredential with a given secret', () => {
  const RUN_TOKEN = 'sk-ant-oat01-run-token-value';
  const withSecret = (expiresAt = '2026-07-01T00:00:00.000Z') => ({
    provider: 'claude-code',
    secret: { expiresAt, token: RUN_TOKEN, type: 'claude-oauth-token' },
  });

  it('probes the given token, not the installed one, and leaves the store alone', async () => {
    await installClaude();
    const credentialFile = path.join(rootDir, 'claude-code', 'credential.json');
    const before = await readFile(credentialFile, 'utf8');
    const fetch = vi.fn(async () => jsonResponse(200, { input_tokens: 9 }));

    const result = await checkAgentCredential(withSecret(), { fetch, now: () => NOW, rootDir });

    expect(result).toEqual({
      checkedAt: '2026-06-01T00:00:00.000Z',
      checkedProvidedSecret: true,
      expiresAt: '2026-07-01T00:00:00.000Z',
      installed: true,
      ok: true,
    });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${RUN_TOKEN}` });
    expect(await readFile(credentialFile, 'utf8')).toBe(before);
  });

  it('reports installed: false when nothing is on disk, and writes nothing', async () => {
    const fetch = vi.fn(async () => jsonResponse(200, { input_tokens: 9 }));

    const result = await checkAgentCredential(withSecret(), { fetch, now: () => NOW, rootDir });

    expect(result).toMatchObject({ installed: false, ok: true });
    expect(await readdir(rootDir).catch(() => [])).toEqual([]);
  });

  it('rejects an expired secret without calling the provider', async () => {
    const fetch = vi.fn();

    const result = await checkAgentCredential(withSecret('2026-05-01T00:00:00.000Z'), {
      fetch,
      now: () => NOW,
      rootDir,
    });

    expect(result).toMatchObject({ installed: false, ok: false });
    expect(result.reason).toContain('expired');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the token out of a provider rejection', async () => {
    const fetch = vi.fn(async () =>
      jsonResponse(401, { error: { message: `Invalid bearer token ${RUN_TOKEN}` } }),
    );

    const result = await checkAgentCredential(withSecret(), { fetch, now: () => NOW, rootDir });

    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(RUN_TOKEN);
  });

  it('answers ok: false for a Codex secret', async () => {
    const fetch = vi.fn();

    const result = await checkAgentCredential(
      { provider: 'codex', secret: { authJson: '{}', type: 'codex-auth-json' } },
      { fetch, now: () => NOW, rootDir },
    );

    expect(result).toMatchObject({ checkedProvidedSecret: true, installed: false, ok: false });
    expect(result.reason).toContain('not supported');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('answers ok: false for an Antigravity secret that is not installed', async () => {
    const fetch = vi.fn();

    const result = await checkAgentCredential(
      {
        provider: 'antigravity',
        secret: {
          tokenJson: JSON.stringify({
            token: { access_token: AGY_ACCESS, refresh_token: AGY_REFRESH },
          }),
          type: 'antigravity-oauth-token',
        },
      },
      { fetch, homeDir: tempDir, now: () => NOW, rootDir },
    );

    expect(result).toMatchObject({
      checkedProvidedSecret: true,
      installed: false,
      ok: false,
      reason: 'Checking an Antigravity credential that is not installed is not supported.',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('marks only a check of the provided secret, never one of the installed store', async () => {
    await installClaude();
    const fetch = vi.fn(async () => jsonResponse(200, { input_tokens: 9 }));

    const installed = await checkAgentCredential(
      { provider: 'claude-code' },
      { fetch, now: () => NOW, rootDir },
    );
    const provided = await checkAgentCredential(withSecret('2026-05-01T00:00:00.000Z'), {
      fetch,
      now: () => NOW,
      rootDir,
    });

    expect(installed).not.toHaveProperty('checkedProvidedSecret');
    expect(provided.checkedProvidedSecret).toBe(true);
  });

  it('refuses a malformed secret by naming the field only', async () => {
    await expect(
      checkAgentCredential(
        {
          provider: 'claude-code',
          secret: { expiresAt: 'x', token: RUN_TOKEN, type: 'claude-oauth-token' },
        },
        { fetch: vi.fn(), now: () => NOW, rootDir },
      ),
    ).rejects.toThrow('secret.expiresAt must be an ISO date');
  });
});
