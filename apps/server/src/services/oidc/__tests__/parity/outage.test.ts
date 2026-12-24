// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Browser } from './browser';
import { authorizeUrl, codeOf, redeem, refresh, signIn, type Tokens, tokensOf } from './flows';
import { startServices } from './services';

const serverUrl = process.env.OIDC_PARITY_DATABASE_URL;

/** Clients sign the user out on `invalid_grant`, so an outage must never look like it. */
describe.skipIf(!serverUrl)('an outage does not sign anyone out', () => {
  let running: Awaited<ReturnType<typeof startServices>>;
  let browser: Browser;
  let tokens: Tokens;

  beforeAll(async () => {
    running = await startServices(serverUrl!, 'outage');
    await running.database.reset();
    browser = new Browser(() => running.main.origin, 'user_a', []);
    tokens = tokensOf(await redeem(browser, codeOf(await signIn(browser, { prompt: 'consent' }))));
  }, 180_000);

  afterAll(async () => {
    await running?.stop();
  });

  const unavailable = { body: { error: 'temporarily_unavailable' }, status: 503 };

  it('when LobeHub cannot say who the user is', async () => {
    const { pool } = running.database;
    await pool.query('ALTER TABLE users RENAME TO users_away');
    try {
      expect(await refresh(browser, tokens.refresh_token)).toMatchObject(unavailable);
    } finally {
      await pool.query('ALTER TABLE users_away RENAME TO users');
    }
    tokens = tokensOf(await refresh(browser, tokens.refresh_token));
  });

  it('and a code can be exchanged afterwards', async () => {
    const { pool } = running.database;
    const code = codeOf(await signIn(browser, { prompt: 'consent' }));
    const paired = await (
      await running.main.OIDCService.initialize()
    ).createCliPairingCode('user_a');
    const pair = () =>
      browser.send('/oidc/token', {
        form: {
          client_id: 'lobehub-cli',
          device_code: paired.code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        },
      });
    await pool.query('ALTER TABLE users RENAME TO users_away');
    try {
      expect(await redeem(browser, code)).toMatchObject(unavailable);
      expect(await pair()).toMatchObject(unavailable);
    } finally {
      await pool.query('ALTER TABLE users_away RENAME TO users');
    }
    tokens = tokensOf(await redeem(browser, code));
    tokensOf(await pair());

    const again = { body: { error: 'invalid_grant' }, status: 400 };
    expect(await redeem(browser, code)).toMatchObject(again);
    expect(await pair()).toMatchObject(again);
  });

  it('when the service is gone', async () => {
    await running.go.stop();

    expect(await refresh(browser, tokens.refresh_token)).toMatchObject(unavailable);
    expect(await browser.send(authorizeUrl())).toMatchObject(unavailable);
    // Tokens are checked with the public keys that the main service has.
    const accepted = await running.main.loginTokens.validateOIDCJWT(tokens.access_token);
    expect(accepted).toMatchObject({ userId: 'user_a' });
  });
});
