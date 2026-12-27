// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { Browser, type Exchange } from './browser';
import {
  answerPages,
  authorizeUrl,
  codeOf,
  confirmDevice,
  goOn,
  interactionOf,
  redeem,
  redeemDevice,
  refresh,
  signIn,
  startDevice,
  type Tokens,
  tokensOf,
} from './flows';
import { SERVICE_TOKEN, startServices } from './services';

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
  }, 180_000);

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
    const { device_code, user_code } = await startDevice(browser);
    const approve = async () => answerPages(browser, await confirmDevice(browser, user_code));
    await refusing(
      'UPDATE ON oidc_device_codes FOR EACH ROW WHEN (NEW.user_id IS NOT NULL)',
      async () => {
        await approve();
      },
    );
    expect((await approve()).headers.location).toMatch('/device/success');
    tokensOf(await redeemDevice(browser, device_code));
  });

  it('and the answer for a device can be repeated', async () => {
    const { pool } = running.database;
    const { device_code, user_code } = await startDevice(browser);
    const uid = interactionOf(await confirmDevice(browser, user_code))!;
    const answered = await browser.send('/oidc/consent', { form: { consent: 'accept', uid } });
    await pool.query('ALTER TABLE oidc_device_codes RENAME TO codes_away');
    try {
      await browser.follow(answered);
    } finally {
      await pool.query('ALTER TABLE codes_away RENAME TO oidc_device_codes');
    }
    const end = await answerPages(browser, await goOn(browser, answered));
    expect(end.headers.location).toMatch('/device/success');
    tokensOf(await redeemDevice(browser, device_code));
  });

  it('and the browser is still signed in', async () => {
    const id = browser.cookies.get('_session')!.value;
    const page = await goOn(browser, await browser.send(authorizeUrl({ prompt: 'consent' })));
    const form = { consent: 'accept', uid: interactionOf(page)! };
    const answered = await browser.send('/oidc/consent', { form });
    await refusing('INSERT ON oidc_sessions FOR EACH ROW', async () => {
      expect((await browser.follow(answered)).headers.location).toMatch('temporarily_unavailable');
    });
    const { rows } = await running.database.pool.query(
      'SELECT id FROM oidc_sessions WHERE id = $1',
      [id],
    );
    expect(rows).toHaveLength(1);
  });

  it('and an answer that cannot be recorded approves nothing', async () => {
    const { pool } = running.database;
    const grants = async () => (await pool.query('SELECT id FROM oidc_grants')).rows;
    // Otherwise the user would only confirm an earlier grant.
    await pool.query('DELETE FROM oidc_grants');
    const uid = interactionOf(
      await goOn(browser, await browser.send(authorizeUrl({ prompt: 'consent' }))),
    )!;
    const answer = () => browser.send('/oidc/consent', { form: { consent: 'accept', uid } });
    await refusing('UPDATE ON oidc_interactions FOR EACH ROW', async () => {
      expect((await answer()).status).toBeGreaterThanOrEqual(500);
    });
    expect(await grants()).toEqual([]);

    const end = await answerPages(browser, await goOn(browser, await answer()));
    tokens = tokensOf(await redeem(browser, codeOf(end)));
  });

  it('and the code of a device can be entered again', async () => {
    const { device_code, user_code } = await startDevice(browser);
    // The form is only gone from the session once the user has confirmed the code.
    await refusing(
      "UPDATE ON oidc_sessions FOR EACH ROW WHEN (NEW.data -> 'state' IS NULL)",
      async () => {
        const failed = await confirmDevice(browser, user_code);
        expect(failed.headers.location).toMatch('temporarily_unavailable');
      },
    );
    const end = await answerPages(browser, await confirmDevice(browser, user_code));
    expect(end.headers.location).toMatch('/device/success');
    tokensOf(await redeemDevice(browser, device_code));
  });

  it('and the code of a device can be entered again after the page was closed', async () => {
    const { pool } = running.database;
    const { device_code, user_code } = await startDevice(browser);
    const state = async () =>
      (await pool.query('SELECT data FROM oidc_device_codes WHERE id = $1', [device_code])).rows[0]
        .data.inFlight;
    const page = new AbortController();
    const other = await pool.connect();
    try {
      // The service has claimed the code and waits here.
      await other.query('BEGIN; LOCK TABLE oidc_interactions');
      const confirmed = confirmDevice(browser, user_code, page.signal);
      confirmed.catch(() => {});
      await vi.waitFor(async () => expect(await state()).toBe(true), 5000);
      page.abort();
      await expect(confirmed).rejects.toThrow();
      await vi.waitFor(async () => expect(await state()).toBe(false), 5000);
    } finally {
      await other.query('ROLLBACK');
      other.release();
    }
    const end = await answerPages(browser, await confirmDevice(browser, user_code));
    expect(end.headers.location).toMatch('/device/success');
  });

  it('and a refusal that cannot be recorded can be repeated', async () => {
    const { device_code, user_code } = await startDevice(browser);
    const refuse = async () =>
      answerPages(browser, await confirmDevice(browser, user_code), 'deny');
    await refusing(
      "UPDATE ON oidc_device_codes FOR EACH ROW WHEN (NEW.data ->> 'error' <> '')",
      async () => {
        await refuse();
      },
    );
    await refuse();
    expect(await redeemDevice(browser, device_code)).toMatchObject({
      body: { error: 'access_denied' },
    });
  });

  // Without `offline_access` the tokens of the device depend on the session.
  it('and a device is only approved together with the session', async () => {
    const { body } = await browser.send('/oidc/device/auth', {
      form: { client_id: 'lobehub-cli', scope: 'openid profile' },
    });
    const { device_code, user_code } = body as { device_code: string; user_code: string };
    const uid = interactionOf(await confirmDevice(browser, user_code))!;
    const answered = await browser.send('/oidc/consent', { form: { consent: 'accept', uid } });
    await refusing('INSERT ON oidc_sessions FOR EACH ROW', async () => {
      await goOn(browser, answered);
      expect(await redeemDevice(browser, device_code)).toMatchObject({
        body: { error: 'authorization_pending' },
      });
    });
    const end = await answerPages(browser, await confirmDevice(browser, user_code));
    expect(end.headers.location).toMatch('/device/success');
    expect((await redeemDevice(browser, device_code)).status).toBe(200);
  });

  it('and an authorization that cannot be read has not expired', async () => {
    const { pool } = running.database;
    const uid = interactionOf(
      await goOn(browser, await browser.send(authorizeUrl({ prompt: 'consent' }))),
    )!;
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await pool.query('ALTER TABLE oidc_interactions RENAME TO interactions_away');
    try {
      for (const response of [
        await browser.send(`/oidc/interaction/${uid}`),
        await browser.send('/oidc/consent', { form: { consent: 'accept', uid } }),
      ])
        expect(response.status).toBeGreaterThanOrEqual(500);
    } finally {
      await pool.query('ALTER TABLE interactions_away RENAME TO oidc_interactions');
      error.mockRestore();
    }
    expect((await browser.send(`/oidc/interaction/${uid}`)).status).toBe(200);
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

  /** What the Go service has logged meanwhile. */
  const logged = async (run: () => Promise<void>) => {
    const from = running.go.logs.length;
    await run();
    return running.go.logs.slice(from).join('');
  };

  it('and the log does not repeat what could not be stored', async () => {
    const { pool } = running.database;
    // PostgreSQL describes the whole row in the details of such an error.
    await pool.query('ALTER TABLE oidc_sessions ADD CONSTRAINT refuse CHECK (false) NOT VALID');
    const known = browser.cookies.get('_session')!.value;
    const log = await logged(async () => {
      try {
        expect((await browser.send('/oidc/device')).status).toBe(503);
      } finally {
        await pool.query('ALTER TABLE oidc_sessions DROP CONSTRAINT refuse');
      }
    });
    expect(log).toContain('23514');
    expect(log).not.toContain(known);
    expect(log).not.toMatch(/secret|Failing row/);
  });

  // The main service signs a browser in before it passes this on. A device posts here, too, and
  // is not signed in, so the path alone does not tell.
  it('and a session that would belong to nobody is no failure', async () => {
    const count = async () =>
      (await running.database.pool.query('SELECT id FROM oidc_sessions')).rows.length;
    const before = await count();
    const log = await logged(async () => {
      const response = await fetch(`${running.go.url}/oidc/device/auth`, {
        headers: { 'x-lobe-oidc-credential': SERVICE_TOKEN },
        redirect: 'manual',
      });
      expect(response.status).toBe(400);
    });
    expect(log).not.toContain('ERROR');
    expect(await count()).toBe(before);
  });

  /** Another tab signs out, or signs in anew, after a request has read the session. */
  const signingOut = async <T>(change: string, id: string, run: () => Promise<T>) => {
    const { pool } = running.database;
    await pool.query(`CREATE OR REPLACE FUNCTION sign_out() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN DELETE FROM oidc_sessions WHERE id = '${id}'; RETURN coalesce(NEW, OLD); END $$`);
    await pool.query(
      `CREATE TRIGGER sign_out BEFORE ${change} ON oidc_interactions FOR EACH ROW EXECUTE FUNCTION sign_out()`,
    );
    try {
      return await run();
    } finally {
      await pool.query('DROP TRIGGER sign_out ON oidc_interactions');
    }
  };

  // The tokens would depend on a session that does not know them.
  it('and an authorization fails when its session has ended meanwhile', async () => {
    const session = () => browser.cookies.get('_session')!.value;
    const { body } = await browser.send('/oidc/device/auth', {
      form: { client_id: 'lobehub-cli', scope: 'openid profile' },
    });
    const { device_code, user_code } = body as { device_code: string; user_code: string };
    const answer = async (page: Exchange) =>
      browser.send('/oidc/consent', { form: { consent: 'accept', uid: interactionOf(page)! } });

    const device = await answer(await confirmDevice(browser, user_code));
    const failed = await signingOut('DELETE', session(), () => browser.follow(device));
    expect(failed).toMatchObject(unavailable);
    const end = await answerPages(browser, await confirmDevice(browser, user_code));
    expect(end.headers.location).toMatch('/device/success');
    expect((await redeemDevice(browser, device_code)).status).toBe(200);

    const scope = 'openid profile email';
    const url = authorizeUrl({ prompt: 'consent', scope });
    const web = await answer(await goOn(browser, await browser.send(url)));
    const lost = await signingOut('DELETE', session(), () => browser.follow(web));
    expect(lost.headers.location ?? '').not.toMatch('code=');
    tokensOf(await redeem(browser, codeOf(await signIn(browser, { prompt: 'consent', scope }))));
  });

  it('and a session that has ended meanwhile does not come back', async () => {
    const { pool } = running.database;
    const other = new Browser(() => running.main.origin, 'user_a', []);
    await redeem(other, codeOf(await signIn(other, { prompt: 'consent' })));
    const id = other.cookies.get('_session')!.value;
    const page = await signingOut('INSERT', id, () =>
      other.send(authorizeUrl({ prompt: 'consent' })),
    );
    expect(interactionOf(page)).toBeTruthy();
    expect(page.setCookie.filter((it) => it.startsWith('_session='))).toEqual([]);
    const { rows } = await pool.query('SELECT id FROM oidc_sessions WHERE id = $1', [id]);
    expect(rows).toEqual([]);
  });

  it.each(['%00', 'a%00b', '%ff'])('and %s from a client is no failure', async (value) => {
    const post = (path: string, raw: string) =>
      browser.send(path, {
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        raw,
      });
    const device = 'urn:ietf:params:oauth:grant-type:device_code';
    const log = await logged(async () => {
      for (const exchange of [
        await post(
          '/oidc/token',
          `client_id=lobehub-desktop&grant_type=refresh_token&refresh_token=${value}`,
        ),
        await post(
          '/oidc/token',
          `client_id=lobehub-desktop&grant_type=authorization_code&code=${value}`,
        ),
        await post(
          '/oidc/token',
          `client_id=lobehub-cli&grant_type=${device}&device_code=${value}`,
        ),
        await post('/oidc/token', `client_id=${value}&grant_type=refresh_token&refresh_token=x`),
        await post('/oidc/token/introspection', `client_id=lobehub-desktop&token=${value}`),
        await post('/oidc/device/auth', `client_id=${value}`),
        await browser.send(`/oidc/auth?client_id=${value}`),
        await browser.send(
          `${authorizeUrl({ prompt: 'consent', state: undefined })}&state=${value}`,
        ),
        await browser.send(`/oidc/interaction/${value}`),
      ])
        expect(exchange.status, exchange.request).toBeLessThan(500);
    });
    expect(log).not.toContain('ERROR');
  });

  it('when the service is gone', async () => {
    const accept = () => running.main.loginTokens.validateOIDCJWT(tokens.access_token);
    await accept();
    await running.go.stop();

    expect(await refresh(browser, tokens.refresh_token)).toMatchObject(unavailable);
    expect(await browser.send(authorizeUrl())).toMatchObject(unavailable);
    // The main service has kept the public keys since the last time.
    expect(await accept()).toMatchObject({ userId: 'user_a' });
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
