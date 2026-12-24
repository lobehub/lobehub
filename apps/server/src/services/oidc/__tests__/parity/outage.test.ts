// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { Browser, type Exchange } from './browser';
import {
  answerPages,
  authorizeUrl,
  codeOf,
  goOn,
  redeem,
  refresh,
  signIn,
  type Tokens,
  tokensOf,
} from './flows';
import { APP_URL, startServices } from './services';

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

  /** Lets the database refuse one kind of change meanwhile. */
  const refusing = async (change: string, run: () => Promise<void>) => {
    const { pool } = running.database;
    const [, table] = / ON (\w+)/.exec(change)!;
    await pool.query(`CREATE OR REPLACE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
    await pool.query(`CREATE TRIGGER refuse BEFORE ${change} EXECUTE FUNCTION refuse()`);
    try {
      await run();
    } finally {
      await pool.query(`DROP TRIGGER refuse ON ${table}`);
    }
  };

  it('when a new refresh token cannot be stored', async () => {
    const { pool } = running.database;
    await refusing('INSERT ON oidc_refresh_tokens FOR EACH ROW', async () => {
      expect(await refresh(browser, tokens.refresh_token)).toMatchObject(unavailable);
    });
    // The old one has not begun to expire, so the outage may last longer than its grace period.
    const { rows } = await pool.query('SELECT consumed_at FROM oidc_refresh_tokens WHERE id = $1', [
      tokens.refresh_token,
    ]);
    expect(rows).toEqual([{ consumed_at: null }]);
    tokens = tokensOf(await refresh(browser, tokens.refresh_token));
  });

  it('and a device can still be approved afterwards', async () => {
    const started = await browser.send('/oidc/device/auth', {
      form: { client_id: 'lobehub-cli', scope: 'openid profile offline_access' },
    });
    const { device_code, user_code } = started.body as Record<string, string>;
    const secretOf = ({ headers }: Exchange) =>
      new URL(headers.location, APP_URL).searchParams.get('xsrf')!;
    const approve = async () => {
      const opened = await browser.send('/oidc/device');
      const shown = await browser.send('/oidc/device', {
        form: { user_code, xsrf: secretOf(opened) },
      });
      const confirmed = await browser.send('/oidc/device', {
        form: { confirm: 'yes', user_code, xsrf: secretOf(shown) },
      });
      return answerPages(browser, await goOn(browser, confirmed));
    };

    await refusing(
      'UPDATE ON oidc_device_codes FOR EACH ROW WHEN (NEW.user_id IS NOT NULL)',
      async () => {
        await approve();
      },
    );
    expect((await approve()).headers.location).toMatch('/device/success');
    tokensOf(
      await browser.send('/oidc/token', {
        form: {
          client_id: 'lobehub-cli',
          device_code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        },
      }),
    );
  });

  it('and a revocation can be repeated', async () => {
    const own = tokensOf(
      await redeem(browser, codeOf(await signIn(browser, { prompt: 'consent' }))),
    );
    const revoke = () =>
      browser.send('/oidc/token/revocation', {
        form: { client_id: 'lobehub-desktop', token: own.refresh_token },
      });
    await refusing('DELETE ON oidc_grants FOR EACH ROW', async () => {
      expect(await revoke()).toMatchObject(unavailable);
    });
    const left = async () =>
      (
        await running.database.pool.query(
          "SELECT id FROM oidc_grants WHERE client_id = 'lobehub-desktop'",
        )
      ).rows;
    const before = (await left()).length;
    expect(await revoke()).toMatchObject({ status: 200 });
    expect(await left()).toHaveLength(before - 1);
    tokens = tokensOf(await redeem(browser, codeOf(await signIn(browser, { prompt: 'consent' }))));
  });

  it('when the service is gone', async () => {
    await running.go.stop();

    expect(await refresh(browser, tokens.refresh_token)).toMatchObject(unavailable);
    expect(await browser.send(authorizeUrl())).toMatchObject(unavailable);
    // Tokens are checked with the public keys that the main service has.
    const accepted = await running.main.loginTokens.validateOIDCJWT(tokens.access_token);
    expect(accepted).toMatchObject({ userId: 'user_a' });
  });

  it('and ends sessions without the service', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await running.main.revokeUser('user_a');
    const { rows } = await running.database.pool.query(
      "SELECT id FROM oidc_refresh_tokens WHERE user_id = 'user_a'",
    );
    expect(rows).toEqual([]);
    error.mockRestore();
  });
});
