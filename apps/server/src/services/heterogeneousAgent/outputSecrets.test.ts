// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { fingerprintSecret, REDACTED_SECRET, redactOutputSecrets } from './outputSecrets';

const OAUTH = `sk-ant-oat01-${'a'.repeat(40)}_-Xy`;
const API_KEY = `sk-ant-api03-${'B'.repeat(60)}`;
const GOOGLE_ACCESS = `ya29.a0AfH6SMC${'G'.repeat(30)}_xyz`;
const GOOGLE_REFRESH = `1//0e${'R'.repeat(40)}_abc`;
const OPENAI_KEY = `sk-proj-${'P'.repeat(40)}`;
const CODEX_REFRESH = `rt_${'C'.repeat(36)}`;
const jwtOf = (payload: Record<string, unknown>) =>
  `${Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${'S'.repeat(32)}`;
const CODEX_JWT = jwtOf({
  'https://api.openai.com/auth': { chatgpt_account_id: 'acct-1' },
  'iss': 'https://auth.openai.com',
});
const USER_APP_JWT = jwtOf({ iss: 'https://my-app.example', sub: 'user-1' });

describe('redactOutputSecrets', () => {
  it('redacts credentials anywhere in the events and reports each once', () => {
    const events = [
      {
        data: { content: `CLAUDE_CODE_OAUTH_TOKEN=${OAUTH}\nHOME=/home/u` },
        stepIndex: 1,
        type: 'tool_result',
      },
      { data: { args: { command: `echo ${OAUTH} ${API_KEY}` } }, stepIndex: 2, type: 'tool_start' },
    ];

    const { events: redacted, secrets } = redactOutputSecrets(events);

    expect(JSON.stringify(redacted)).not.toContain('sk-ant-');
    expect(redacted[0].data.content).toBe(
      `CLAUDE_CODE_OAUTH_TOKEN=${REDACTED_SECRET}\nHOME=/home/u`,
    );
    expect(redacted[1].stepIndex).toBe(2);
    expect(secrets).toEqual([
      { fingerprint: fingerprintSecret(OAUTH), kind: 'anthropic-oauth-token' },
      { fingerprint: fingerprintSecret(API_KEY), kind: 'anthropic-api-key' },
    ]);
  });

  it('redacts Antigravity Google OAuth tokens and OpenAI / Codex credentials while leaving unrelated JWTs intact', () => {
    const events = [
      {
        data: {
          content: JSON.stringify({
            access_token: GOOGLE_ACCESS,
            codex_jwt: CODEX_JWT,
            codex_refresh: CODEX_REFRESH,
            openai_key: OPENAI_KEY,
            refresh_token: GOOGLE_REFRESH,
            user_jwt: USER_APP_JWT,
          }),
        },
        stepIndex: 1,
        type: 'tool_result',
      },
    ];

    const { events: redacted, secrets } = redactOutputSecrets(events);
    const out = redacted[0].data.content;

    expect(out).not.toContain(GOOGLE_ACCESS);
    expect(out).not.toContain(GOOGLE_REFRESH);
    expect(out).not.toContain(OPENAI_KEY);
    expect(out).not.toContain(CODEX_REFRESH);
    expect(out).not.toContain(CODEX_JWT);
    expect(out).toContain(USER_APP_JWT);
    expect(secrets).toEqual([
      { fingerprint: fingerprintSecret(GOOGLE_ACCESS), kind: 'google-oauth-access-token' },
      { fingerprint: fingerprintSecret(GOOGLE_REFRESH), kind: 'google-oauth-refresh-token' },
      { fingerprint: fingerprintSecret(OPENAI_KEY), kind: 'openai-api-key' },
      { fingerprint: fingerprintSecret(CODEX_REFRESH), kind: 'openai-codex-refresh-token' },
      { fingerprint: fingerprintSecret(CODEX_JWT), kind: 'openai-codex-jwt' },
    ]);
  });

  it('returns a batch without credentials untouched', () => {
    const events = [
      { data: { content: 'sk-ant- is a prefix, not a key; https://example.com' }, type: 'text' },
      { data: { content: `app token ${USER_APP_JWT}` }, type: 'text' },
    ];
    const result = redactOutputSecrets(events);
    expect(result.events).toBe(events);
    expect(result.secrets).toEqual([]);
  });

  it('fingerprints without revealing the secret', () => {
    const fingerprint = fingerprintSecret(OAUTH);
    expect(fingerprint).toMatch(/^[\da-f]{16}$/);
    expect(OAUTH).not.toContain(fingerprint);
  });
});
